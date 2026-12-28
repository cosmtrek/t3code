import { htmlRenderCitation } from "@t3tools/client-runtime/html-render-citation";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import { ThreadId, type EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { AssistantCitation } from "@t3tools/contracts/assistantCitations";
import type { BotHtmlRenderReference } from "@t3tools/fork-client/bots";
import {
  parseT3UiGuestMessage,
  T3UI_FILL_DRAFT_METHOD,
  T3UI_SEND_MESSAGE_METHOD,
} from "@t3tools/fork-client/ui";
import { HTML_RENDER_COLUMN_WIDTH, htmlRenderFitHeight } from "@t3tools/shared/htmlRender";
import { Maximize2Icon, PanelRightOpenIcon } from "lucide-react";
import {
  createContext,
  use,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ComponentProps,
} from "react";
import { createPortal } from "react-dom";

import { HtmlRenderDialog } from "~/components/chat/HtmlRenderDialog";
import { HtmlRenderFrame } from "~/components/chat/HtmlRenderFrame";
import { HtmlRenderDocument } from "~/components/files/BrowserDocumentFrame";
import { toastManager } from "~/components/ui/toast";
import { Button } from "~/components/ui/button";
import { SharedTooltipTrigger } from "~/components/ui/shared-tooltip";
import { observeResize } from "~/lib/observeResize";
import { readEnvironmentScope } from "~/state/session";

import { forkRequest, useForkAccess } from "../forkApiAccess";
import { cancelBotSend, confirmBotSend } from "./BotSendConfirmDialog";
import {
  allowsWidgetActivation,
  blockedWidgetBridgeMessage,
  sendWidgetMessage,
  widgetDocumentUrl,
} from "./botHtmlBridge";
import { botWidgetState, flushWidgetState, widgetPath } from "./botWidgetState";

export const BotHtmlActionsContext = createContext<{
  readonly botId: string;
  readonly botName: string;
  readonly cite: (citation: AssistantCitation) => boolean;
  readonly fillDraft: (text: string) => boolean;
  readonly send: (text: string) => Promise<string | null>;
  readonly openRender: (messageId: string, render: BotHtmlRenderReference) => void;
  readonly wide: boolean;
} | null>(null);

let nextInstanceId = 0;
const allocateInstanceId = () => `bot-html:${++nextInstanceId}`;

function WidgetDocument({
  environmentId,
  widgetId,
  document,
}: {
  readonly environmentId: EnvironmentId;
  readonly widgetId: string;
  readonly document: ComponentProps<typeof HtmlRenderDocument>;
}) {
  const actions = use(BotHtmlActionsContext);
  const localRef = useRef<HTMLIFrameElement>(null);
  const frameRef = document.frameRef ?? localRef;
  const instance = useRef<{
    readonly id: string;
    readonly invalidate: () => void;
    loads: number;
    lastFill: number;
  } | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- registers the opaque iframe document with the shared widget coordinator at commit
  useLayoutEffect(() => {
    const frame = frameRef.current;
    if (!frame) return;
    const id = allocateInstanceId();
    const unmount = botWidgetState.mount(environmentId, widgetId, {
      hostInstanceId: id,
      postSync: (message) => {
        if (instance.current?.id === id) frame.contentWindow?.postMessage(message, "*");
      },
    });
    const invalidate = () => {
      if (instance.current?.id !== id) return;
      instance.current = null;
      cancelBotSend(id);
      unmount();
    };
    instance.current = { id, invalidate, loads: 0, lastFill: -Infinity };
    return invalidate;
  }, [frameRef, environmentId, widgetId]);

  const intercept: NonNullable<typeof document.interceptMessage> = (frame, event) => {
    const current = instance.current;
    if (!current || event.source !== frame.contentWindow) return true;
    const page = frame.contentWindow;
    const post = (message: object) => {
      if (instance.current === current && frame.isConnected) page?.postMessage(message, "*");
    };
    const blocked = blockedWidgetBridgeMessage(event.data);
    if (blocked) {
      if (blocked.reply) post(blocked.reply);
      return true;
    }

    const message = parseT3UiGuestMessage(event.data);
    if (!message || message.params.widgetId !== widgetId) return false;
    if (botWidgetState.handleGuestMessage(environmentId, current.id, message)) return true;
    if (message.method !== T3UI_FILL_DRAFT_METHOD && message.method !== T3UI_SEND_MESSAGE_METHOD)
      return false;

    const reply = (result: object) => post({ jsonrpc: "2.0", id: message.id, result });
    if (message.method === T3UI_SEND_MESSAGE_METHOD) {
      const view = frame.ownerDocument.defaultView;
      void sendWidgetMessage({
        text: message.params.text,
        hasActivation: () => !!actions && allowsWidgetActivation(frame, event),
        canSend: () => readEnvironmentScope(environmentId, AuthOrchestrationOperateScope),
        isCurrent: () =>
          instance.current === current && frame.isConnected && frame.contentWindow === page,
        confirm: (text) =>
          actions && view
            ? confirmBotSend({
                instanceId: current.id,
                view,
                botName: actions.botName,
                text,
              })
            : null,
        send: (text) => actions?.send(text) ?? Promise.resolve("unavailable"),
      }).then(
        (result) => {
          if (result) reply(result);
        },
        () => reply({ sent: false, reason: "unavailable" }),
      );
      return true;
    }

    const fail = (reason: string) => reply({ ok: false, reason });
    const text = message.params.text.trim();
    if (!actions || !allowsWidgetActivation(frame, event)) {
      fail("inactive");
    } else if (!text) {
      fail("invalid_text");
    } else {
      const now = performance.now();
      if (now - current.lastFill < 500) fail("cooldown");
      else {
        current.lastFill = now;
        if (actions.fillDraft(text)) {
          reply({ ok: true });
          document.onSelectionHandled?.();
        } else fail("unavailable");
      }
    }
    return true;
  };

  return (
    <HtmlRenderDocument
      {...document}
      frameRef={frameRef}
      interceptMessage={intercept}
      onFrameLoad={() => {
        const current = instance.current;
        if (current && ++current.loads > 1) current.invalidate();
      }}
    />
  );
}

type CardProps = {
  readonly environmentId: EnvironmentId;
  readonly render: BotHtmlRenderReference;
  readonly messageId: string;
  readonly inPanel?: boolean;
  readonly hideOpenInPanel?: boolean;
  readonly actionsContainer?: Element | null | undefined;
};

export function BotHtmlRenderFrame({
  environmentId,
  render,
  messageId,
  inPanel,
  hideOpenInPanel,
  actionsContainer,
}: CardProps) {
  const actions = use(BotHtmlActionsContext);
  const cite = actions
    ? (text: string) =>
        actions.cite(
          htmlRenderCitation(
            { environmentId, threadId: ThreadId.make(actions.botId) },
            messageId,
            text,
          ),
        )
    : undefined;
  const openInPanel =
    !inPanel && !hideOpenInPanel && actions?.wide ? (
      <SharedTooltipTrigger
        label="Open in panel"
        render={
          <Button
            variant="ghost-muted"
            size="icon-xs"
            aria-label="Open in panel"
            onClick={() => {
              flushWidgetState();
              actions.openRender(messageId, render);
            }}
          />
        }
      >
        <PanelRightOpenIcon />
      </SharedTooltipTrigger>
    ) : undefined;

  return render.sandboxVersion === 2 && render.widgetId ? (
    <SandboxCard
      key={JSON.stringify([environmentId, actions?.botId, render.widgetId])}
      environmentId={environmentId}
      render={render}
      widgetId={render.widgetId}
      onCite={cite}
      extraActions={openInPanel}
      actionsContainer={actionsContainer}
    />
  ) : (
    <HtmlRenderFrame
      environmentId={environmentId}
      htmlRender={render}
      threadRef={undefined}
      onCite={cite}
      extraActions={openInPanel}
      actionsContainer={actionsContainer}
    />
  );
}

function SandboxCard({
  environmentId,
  render,
  widgetId,
  onCite,
  extraActions,
  actionsContainer,
}: Pick<CardProps, "environmentId" | "render" | "actionsContainer"> & {
  readonly widgetId: string;
  readonly onCite: ((text: string) => boolean) | undefined;
  readonly extraActions: React.ReactNode;
}) {
  const access = useForkAccess(environmentId);
  const origin = access ? new URL(access.httpBase).origin : null;
  const selection = onCite !== undefined;
  const [inline, setInline] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const [nearViewport, setNearViewport] = useState(false);
  const boxRef = useRef<HTMLDivElement>(null);
  const [expanded, setExpanded] = useState<string | null>(null);
  const [width, setWidth] = useState(HTML_RENDER_COLUMN_WIDTH);
  const [measured, setMeasured] = useState<number>();
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- waits for the preview lane to approach the viewport before requesting a short-lived URL
  useEffect(() => {
    const box = boxRef.current;
    if (!box || nearViewport || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) setNearViewport(true);
      },
      { rootMargin: "400px 0px" },
    );
    observer.observe(box);
    return () => observer.disconnect();
  }, [nearViewport]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- mints the scoped document URL when the preview is near the viewport
  useEffect(() => {
    if (
      !origin ||
      inline ||
      failed ||
      (!nearViewport && typeof IntersectionObserver !== "undefined")
    )
      return;
    const controller = new AbortController();
    void forkRequest<{ token: string }>(environmentId, `${widgetPath(widgetId)}/document-token`, {
      method: "POST",
      signal: controller.signal,
    }).then(
      ({ token }) => {
        if (!controller.signal.aborted)
          setInline(widgetDocumentUrl(origin, widgetId, token, selection, false));
      },
      () => {
        if (!controller.signal.aborted) setFailed(true);
      },
    );
    return () => controller.abort();
  }, [origin, inline, failed, nearViewport, environmentId, widgetId, selection]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- follows environment events and flushes widget writes as the page leaves
  useEffect(() => {
    const stop = botWidgetState.follow(environmentId);
    const flush = () => flushWidgetState();
    window.addEventListener("pagehide", flush);
    return () => {
      stop();
      window.removeEventListener("pagehide", flush);
      flushWidgetState();
    };
  }, [environmentId]);
  const height = htmlRenderFitHeight(render, width, measured);
  const observe = (box: HTMLDivElement) => {
    boxRef.current = box;
    setWidth(box.clientWidth);
    return observeResize(box, ([entry]) => {
      if (entry) setWidth(entry.contentRect.width);
    });
  };
  const actions = inline ? (
    <>
      {extraActions}
      <SharedTooltipTrigger
        label="Open full screen"
        render={
          <Button
            variant="ghost-muted"
            size="icon-xs"
            aria-label="Open full screen"
            onClick={async () => {
              await botWidgetState.flush(environmentId, widgetId);
              const grant = origin
                ? await forkRequest<{ token: string }>(
                    environmentId,
                    `${widgetPath(widgetId)}/document-token`,
                    { method: "POST" },
                  ).catch(() => null)
                : null;
              if (grant && origin) {
                setExpanded(
                  (current) =>
                    current ?? widgetDocumentUrl(origin, widgetId, grant.token, selection, true),
                );
              } else {
                toastManager.add({
                  type: "error",
                  title: "Unable to open full screen",
                  description: "Try opening the preview again.",
                });
              }
            }}
          />
        }
      >
        <Maximize2Icon />
      </SharedTooltipTrigger>
    </>
  ) : null;

  return (
    <div className="group/html-render flex flex-col">
      {actionsContainer !== undefined ? (
        actionsContainer !== null && actions !== null ? (
          createPortal(actions, actionsContainer)
        ) : null
      ) : (
        <div className="flex h-7 items-center justify-end gap-1 pe-2 opacity-0 transition-opacity duration-150 focus-within:opacity-100 group-hover/html-render:opacity-100 pointer-coarse:opacity-100 sm:h-6">
          {actions}
        </div>
      )}
      <div ref={observe} className="relative" style={{ height }}>
        {inline ? (
          <>
            <WidgetDocument
              key={inline}
              environmentId={environmentId}
              widgetId={widgetId}
              document={{
                src: inline,
                title: render.title,
                className: "block size-full",
                containScroll: true,
                loading: "eager",
                awaitingHeight: measured === undefined,
                onContentHeight: setMeasured,
                onCite,
              }}
            />
            {expanded ? (
              <HtmlRenderDialog
                src={expanded}
                htmlRender={render}
                threadRef={undefined}
                onCite={onCite}
                onClose={() => setExpanded(null)}
                renderDocument={(document) => (
                  <WidgetDocument
                    key={document.src}
                    environmentId={environmentId}
                    widgetId={widgetId}
                    document={document}
                  />
                )}
              />
            ) : null}
          </>
        ) : failed ? (
          <div className="flex size-full items-center justify-center gap-2 text-xs text-muted-foreground">
            <p>Unable to load {render.title}</p>
            <Button variant="ghost-muted" size="xs" onClick={() => setFailed(false)}>
              Retry
            </Button>
          </div>
        ) : null}
      </div>
    </div>
  );
}
