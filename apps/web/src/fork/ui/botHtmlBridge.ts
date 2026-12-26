import { isSafeSandboxV2ImageUrl } from "@t3tools/fork-client/ui";

import { isBotSendConfirmActive } from "./BotSendConfirmDialog";
import { widgetPath } from "./botWidgetState";

export function widgetDocumentUrl(
  origin: string,
  widgetId: string,
  token: string,
  cite: boolean,
  fullscreen: boolean,
) {
  return `${origin}/api/fork${widgetPath(widgetId)}/document?t3ui-doc-token=${encodeURIComponent(token)}${cite ? "&t3-selection=1" : ""}${fullscreen ? "&t3-fullscreen=1" : ""}`;
}

export function allowsWidgetActivation(frame: HTMLIFrameElement, event: MessageEvent) {
  const activation = frame.ownerDocument.defaultView?.navigator.userActivation;
  return (
    event.source === frame.contentWindow &&
    frame.ownerDocument.activeElement === frame &&
    (!activation || activation.isActive)
  );
}

export function isSafeWidgetImage(params: unknown) {
  if (!params || typeof params !== "object") return false;
  const { src, images } = params as Record<string, unknown>;
  return (
    isSafeSandboxV2ImageUrl(src) &&
    (images === undefined ||
      (Array.isArray(images) &&
        images.every(
          (entry: unknown) =>
            entry !== null &&
            typeof entry === "object" &&
            isSafeSandboxV2ImageUrl(Reflect.get(entry, "src")),
        )))
  );
}

export function blockedWidgetBridgeMessage(data: unknown) {
  if (!data || typeof data !== "object") return;
  const { jsonrpc, method, id, params } = data as Record<string, unknown>;
  if (jsonrpc === "2.0" && method === "ui/open-link") {
    return {
      reply:
        typeof id === "string" || typeof id === "number"
          ? { jsonrpc: "2.0", id, error: { code: -32601, message: "Links are disabled." } }
          : undefined,
    };
  }
  if (method === "t3/notifications/open-image" && !isSafeWidgetImage(params)) {
    return { reply: undefined };
  }
}

export function appendWidgetDraft(value: string, text: string) {
  return value === "" ? text : `${value}\n\n${text}`;
}

export async function sendWidgetMessage({
  text,
  hasActivation,
  canSend,
  isCurrent,
  confirm,
  send,
}: {
  readonly text: string;
  readonly hasActivation: () => boolean;
  readonly canSend: () => boolean;
  readonly isCurrent: () => boolean;
  readonly confirm: (text: string) => Promise<boolean> | null;
  readonly send: (text: string) => Promise<string | null>;
}) {
  if (isBotSendConfirmActive()) return { sent: false, reason: "busy" };
  if (!hasActivation()) return { sent: false, reason: "inactive" };
  const trimmedText = text.trim();
  if (!trimmedText) return { sent: false, reason: "invalid_text" };
  if (!canSend()) return { sent: false, reason: "forbidden" };
  const confirmation = confirm(trimmedText);
  if (!confirmation) return { sent: false, reason: "busy" };
  const approved = await confirmation;
  if (!isCurrent()) return;
  if (!approved) return { sent: false, reason: "cancelled" };
  if (!canSend()) return { sent: false, reason: "forbidden" };
  const error = await send(trimmedText);
  return error === null ? { sent: true } : { sent: false, reason: error };
}
