import { BotHtmlRenderFrame } from "../ui/BotHtmlRenderFrame";
import { useAtomValue } from "@effect/atom-react";
import { maskMarkdownFrontmatter } from "@t3tools/shared/markdownFrontmatter";
import { isHostPath, workspaceRelativeFilePath } from "@t3tools/shared/path";
import { resolvePathLinkTarget } from "@t3tools/shared/fileLinks";
import {
  BOT_MEMORY_INDEX,
  botMemoryEntryName,
  botMemoryIndexBody,
  botWorkspaceFilePath,
  type BotWorkspaceTab,
} from "@t3tools/fork-client/bots";
import { invalidatesBot } from "@t3tools/fork-client/sse";
import { ThreadId, type EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useNavigate } from "@tanstack/react-router";
import {
  ArrowLeftIcon,
  BookOpenIcon,
  CheckIcon,
  ChevronDownIcon,
  CircleUserRoundIcon,
  ClockIcon,
  ExternalLinkIcon,
  FileTextIcon,
  HistoryIcon,
  ListTodoIcon,
  MessageSquareIcon,
  MessageSquareWarningIcon,
  QuoteIcon,
  WrenchIcon,
  XIcon,
} from "lucide-react";
import {
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
  type ComponentProps,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
} from "react";

import ChatMarkdown from "../../components/ChatMarkdown";
import { LinkedThread } from "../../components/chat/LinkedThreadPane";
import { MessageCopyButton } from "../../components/chat/MessageCopyButton";
import FilePreviewPanel from "../../components/files/FilePreviewPanel";
import { RightPanelResizeHandle } from "../../components/preview/RightPanelResizeHandle";
import { Button } from "../../components/ui/button";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../../components/ui/menu";
import { SharedTooltipTrigger } from "../../components/ui/shared-tooltip";
import { Spinner } from "../../components/ui/spinner";
import { DraftId } from "../../composerDraftStore";
import { useResizeDrag } from "../../hooks/useResizeDrag";
import { RESIZABLE_WIDTH_PROPERTY } from "../../hooks/useResizableWidth";
import { useStableCallback } from "../../hooks/useStableCallback";
import { observeResize } from "../../lib/observeResize";
import { cn } from "../../lib/utils";
import { linkedThreadSurface, linkedThreadTitle } from "../../linkedThreadSurface";
import { useThreadShell } from "../../state/entities";
import { primaryServerKeybindingsAtom, serverEnvironment } from "../../state/server";
import { useEnvironmentShellStatus } from "../../state/shell";
import { EmbeddedThreadChat } from "../EmbeddedThreadChat";
import { IconAction } from "../inbox/IconAction";
import { PaneHeader } from "../inbox/PaneHeader";
import { useForkResource } from "../useForkResource";
import { openFullBotThread, type BotThreadTarget } from "./botWorkspacePanelActions";
import {
  BOT_PANEL_WIDTH_STORAGE_KEY,
  DEFAULT_BOT_WORKSPACE_VIEW,
  botWorkspaceKey,
  useBotWorkspaceStore,
  withoutMissingThread,
  type BotWorkspaceDetailEntry,
  type BotWorkspaceRecentFile,
  type BotWorkspaceView,
} from "./botWorkspaceStore";

let revealRequestCounter = 0;
function nextRevealRequestId(): number {
  revealRequestCounter += 1;
  return revealRequestCounter;
}

const PAGES = [
  { id: "work", label: "Work", Icon: ListTodoIcon },
  { id: "profile", label: "Profile", Icon: CircleUserRoundIcon },
] as const;

const DEFAULT_PANEL_WIDTH = 420;
const MIN_PANEL_WIDTH = 300;
const INLINE_CHAT_MIN_WIDTH = 420;

function readPersistedWidth(): number {
  try {
    const raw = window.localStorage.getItem(BOT_PANEL_WIDTH_STORAGE_KEY);
    const parsed: unknown = raw === null ? null : JSON.parse(raw);
    const legacy =
      typeof parsed === "object" && parsed !== null
        ? (parsed as { overview?: unknown; detail?: unknown })
        : null;
    for (const value of [parsed, legacy?.overview, legacy?.detail]) {
      if (typeof value === "number" && Number.isFinite(value)) {
        return Math.max(MIN_PANEL_WIDTH, Math.round(value));
      }
    }
  } catch {
    // Storage may be unavailable or contain malformed JSON.
  }
  return DEFAULT_PANEL_WIDTH;
}

function useBotPanelWidth(overlay: boolean) {
  const panelRef = useRef<HTMLElement>(null);
  const insetRef = useRef<HTMLSpanElement>(null);
  const [preferredWidth, setPreferredWidth] = useState(readPersistedWidth);
  const [measuredMax, setMeasuredMax] = useState<number>();
  const maxWidth = measuredMax ?? DEFAULT_PANEL_WIDTH;
  const clamp = (width: number) => Math.max(MIN_PANEL_WIDTH, Math.min(maxWidth, Math.round(width)));
  const width = clamp(preferredWidth);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- measures the panel's containing block and the resolved CSS titlebar inset
  useLayoutEffect(() => {
    const panel = panelRef.current;
    const parent = panel?.parentElement;
    const view = panel?.ownerDocument.defaultView;
    if (!parent || !view) return;
    const inset = insetRef.current;
    const measure = () => {
      const parentWidth = parent.getBoundingClientRect().width;
      const left = overlay ? (inset?.getBoundingClientRect().width ?? 0) : INLINE_CHAT_MIN_WIDTH;
      setMeasuredMax(
        parentWidth > 0 ? Math.max(MIN_PANEL_WIDTH, Math.floor(parentWidth - left)) : undefined,
      );
    };
    measure();
    const stopObserving = observeResize(inset ? [parent, inset] : parent, measure);
    view.addEventListener("resize", measure);
    return () => {
      view.removeEventListener("resize", measure);
      stopObserving();
    };
  }, [overlay]);

  const persist = useStableCallback((nextWidth: number) => {
    setPreferredWidth(nextWidth);
    try {
      window.localStorage.setItem(BOT_PANEL_WIDTH_STORAGE_KEY, JSON.stringify(nextWidth));
    } catch {
      // Private mode: width choices last for this session only.
    }
  });

  const applyWidth = (handle: HTMLElement, nextWidth: number) => {
    panelRef.current?.style.setProperty(RESIZABLE_WIDTH_PROPERTY, `${nextWidth}px`);
    handle.setAttribute("aria-valuenow", String(nextWidth));
  };
  const restoreWidth = useStableCallback((handle: HTMLElement) => applyWidth(handle, width));

  const drag = useResizeDrag<HTMLElement>((event) => {
    const handle = event.currentTarget;
    const startWidth = width;
    return {
      width: startWidth,
      edge: "left",
      bounds: { min: MIN_PANEL_WIDTH, max: maxWidth },
      resize(nextWidth) {
        const rounded = Math.round(nextWidth);
        applyWidth(handle, rounded);
        return rounded;
      },
      finish(finalWidth, moved) {
        if (moved && finalWidth !== startWidth) persist(finalWidth);
        else restoreWidth(handle);
      },
      cleanup(committed) {
        if (!committed) restoreWidth(handle);
      },
    };
  });

  const { refresh } = drag;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reapplies the live drag after React updates the bounds
  useLayoutEffect(() => refresh({ min: MIN_PANEL_WIDTH, max: maxWidth }), [refresh, maxWidth]);

  return {
    panelRef,
    insetRef,
    width,
    maxWidth,
    setWidth(next: number) {
      const clamped = clamp(next);
      if (clamped !== width) persist(clamped);
    },
    resetWidth: () => persist(DEFAULT_PANEL_WIDTH),
    handlers: {
      ref: drag.ref,
      onPointerDown: drag.onPointerDown,
      onPointerMove: drag.onPointerMove,
      onPointerUp: drag.onPointerUp,
      onPointerCancel: drag.onPointerCancel,
      onLostPointerCapture: drag.onLostPointerCapture,
    },
  };
}

export function useBotWorkspace(
  environmentId: EnvironmentId,
  botId: string,
  workThreadId: string | null,
  cwd: string | undefined,
) {
  const threadId = ThreadId.make(workThreadId ?? `bot-files:${botId}`);
  const ref = { environmentId, threadId };
  const key = botWorkspaceKey(environmentId, botId);
  const saved = useBotWorkspaceStore((state) => state.byBot[key]) ?? DEFAULT_BOT_WORKSPACE_VIEW;
  const update = (patch: Partial<BotWorkspaceView>) =>
    useBotWorkspaceStore.getState().update(key, patch);
  // Only a restored thread carried over from storage falls back when gone; one the user just
  // opened says it is unavailable.
  const [restored, setRestored] = useState(true);
  const savedTop = saved.stack.at(-1) ?? null;
  const savedThread = savedTop?.kind === "thread" ? savedTop.target : null;
  const localThread = savedThread && !("viaEnvironmentId" in savedThread) ? savedThread : null;
  const threadShell = useThreadShell(localThread);
  const shellStatus = useEnvironmentShellStatus(localThread?.environmentId ?? null);
  const { page, stack, recentFiles, doneShown, settingsShown } = withoutMissingThread(
    saved,
    restored && localThread !== null && shellStatus === "live" && threadShell === null,
  );
  const topDetail = stack.at(-1) ?? null;

  const makeFileEntry = (path: string, line?: number): BotWorkspaceDetailEntry => ({
    kind: "file",
    relativePath: cwd ? resolvePathLinkTarget(path, cwd) : path,
    ...(line === undefined ? {} : { revealLine: line }),
    revealRequestId: nextRevealRequestId(),
  });

  return {
    ref,
    environmentId,
    botId,
    page,
    stack,
    topDetail,
    pageSelected: topDetail === null,
    recentFiles,
    threadShell,
    showPage: (next: BotWorkspaceTab) => useBotWorkspaceStore.getState().selectPage(key, next),
    openThread: (target: BotThreadTarget, title?: string) => {
      setRestored(false);
      useBotWorkspaceStore
        .getState()
        .pushDetail(key, { kind: "thread", target, ...(title ? { title } : {}) });
    },
    openFile: (path: string, line?: number) => {
      useBotWorkspaceStore.getState().pushDetail(key, makeFileEntry(path, line));
    },
    switchFile: (path: string, line?: number) => {
      useBotWorkspaceStore.getState().replaceTop(key, makeFileEntry(path, line));
    },
    openMemory: (name: string, title: string) => {
      useBotWorkspaceStore.getState().pushDetail(key, { kind: "memory", name, title });
    },
    openSkill: (skillKind: "skill" | "shared-skill", folder: string, title: string) => {
      useBotWorkspaceStore.getState().pushDetail(key, { kind: "skill", skillKind, folder, title });
    },
    openPreview: (preview: Omit<Extract<BotWorkspaceDetailEntry, { kind: "preview" }>, "kind">) => {
      useBotWorkspaceStore.getState().pushDetail(key, { kind: "preview", ...preview });
    },
    popDetail: () => useBotWorkspaceStore.getState().popDetail(key),
    clearStack: () => useBotWorkspaceStore.getState().clearStack(key),
    doneShown,
    setDoneShown: (shown: boolean) => update({ doneShown: shown }),
    settingsShown,
    setSettingsShown: (shown: boolean) => update({ settingsShown: shown }),
  };
}

interface DetailViewContext {
  readonly files: ReturnType<typeof useBotWorkspace>;
  readonly cwd: string | undefined;
  readonly memoryPath: string | undefined;
  readonly botName: string;
  readonly hasThread: boolean;
  readonly navigate: ReturnType<typeof useNavigate>;
  readonly keybindings: ComponentProps<typeof FilePreviewPanel>["keybindings"];
  readonly availableEditors: ComponentProps<typeof FilePreviewPanel>["availableEditors"];
  readonly detailHeaderSlot: HTMLSpanElement | null;
}

interface DetailViewSpec<K extends BotWorkspaceDetailEntry["kind"]> {
  readonly icon: (entry: Extract<BotWorkspaceDetailEntry, { kind: K }>) => ReactNode;
  readonly title: (
    entry: Extract<BotWorkspaceDetailEntry, { kind: K }>,
    ctx: DetailViewContext,
  ) => string;
  readonly tooltip?: (
    entry: Extract<BotWorkspaceDetailEntry, { kind: K }>,
    ctx: DetailViewContext,
  ) => string | undefined;
  readonly headerActions?: (
    entry: Extract<BotWorkspaceDetailEntry, { kind: K }>,
    ctx: DetailViewContext,
  ) => ReactNode;
  readonly body: (
    entry: Extract<BotWorkspaceDetailEntry, { kind: K }>,
    ctx: DetailViewContext,
  ) => ReactNode;
}

function fileBasename(relativePath: string): string {
  return relativePath.split(/[\\/]/).at(-1) || relativePath;
}

function RecentFilesDropdown({
  currentPath,
  recentFiles,
  onSelect,
}: {
  readonly currentPath: string;
  readonly recentFiles: ReadonlyArray<BotWorkspaceRecentFile>;
  readonly onSelect: (path: string, line?: number) => void;
}) {
  if (recentFiles.length <= 1) return null;
  return (
    <Menu>
      <MenuTrigger
        render={
          <Button size="xs" variant="ghost-muted" aria-label="Recent files" title="Recent files" />
        }
      >
        <HistoryIcon aria-hidden className="size-3.5" />
        <ChevronDownIcon aria-hidden className="size-3 opacity-70" />
      </MenuTrigger>
      <MenuPopup align="end" className="max-w-72">
        {recentFiles.map((file) => {
          const active = file.relativePath === currentPath;
          return (
            <MenuItem
              key={file.relativePath}
              onClick={() => onSelect(file.relativePath, file.revealLine)}
            >
              <FileTextIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
              <span className="min-w-0 flex-1 truncate">{fileBasename(file.relativePath)}</span>
              {active ? <CheckIcon aria-hidden className="size-3.5 shrink-0" /> : null}
            </MenuItem>
          );
        })}
      </MenuPopup>
    </Menu>
  );
}

function BotWorkspaceDocDetail({
  environmentId,
  botId,
  kind,
  name,
  memoryPath,
  onOpenMemoryEntry,
}: {
  readonly environmentId: EnvironmentId;
  readonly botId: string;
  readonly kind: "memory" | "skill" | "shared-skill";
  readonly name: string;
  readonly memoryPath: string | undefined;
  readonly onOpenMemoryEntry?: (entry: string) => void;
}) {
  const filename = kind === "memory" ? name : "SKILL.md";
  const isMemoryIndex = kind === "memory" && name === BOT_MEMORY_INDEX;
  const resource = useForkResource<{ readonly name: string; readonly text: string }>(
    environmentId,
    botWorkspaceFilePath(botId, kind, name),
    (event) => invalidatesBot(event, botId, "profile"),
  );
  return (
    <div className="min-h-0 flex-1 scrollbar-gutter-stable overflow-y-auto py-4 ps-3 pe-1.5">
      {resource.data ? (
        /\.md$/i.test(filename) ? (
          <ChatMarkdown
            text={
              isMemoryIndex
                ? botMemoryIndexBody(resource.data.text)
                : maskMarkdownFrontmatter(resource.data.text)
            }
            cwd={isMemoryIndex ? memoryPath : undefined}
            onOpenFileInPanel={
              isMemoryIndex && onOpenMemoryEntry
                ? (path) => {
                    const entry = botMemoryEntryName(
                      memoryPath ? (workspaceRelativeFilePath(path, memoryPath) ?? path) : path,
                    );
                    if (entry !== null) onOpenMemoryEntry(entry);
                  }
                : undefined
            }
            className="text-sm"
          />
        ) : (
          <pre className="text-xs whitespace-pre-wrap wrap-anywhere">{resource.data.text}</pre>
        )
      ) : resource.error ? (
        <div className="flex flex-col items-start gap-2">
          <p className="text-sm text-error-foreground">{resource.error.message}</p>
          <Button size="xs" variant="ghost" onClick={() => void resource.refresh()}>
            Retry
          </Button>
        </div>
      ) : (
        <div className="flex justify-center py-8">
          <Spinner />
        </div>
      )}
    </div>
  );
}

function BotWorkspacePreviewDetail({
  entry,
  environmentId,
  cwd,
  onOpenFile,
  headerActionsSlot,
}: {
  readonly entry: Extract<BotWorkspaceDetailEntry, { kind: "preview" }>;
  readonly environmentId: EnvironmentId;
  readonly cwd: string | undefined;
  readonly onOpenFile: (path: string, line?: number) => void;
  readonly headerActionsSlot: HTMLSpanElement | null;
}) {
  const singleRenderInHeader =
    entry.previewKind === "render" &&
    entry.reports?.length === 1 &&
    entry.reports[0]?.renders.length === 1;
  return (
    <div className="flex min-h-0 flex-1 scrollbar-gutter-stable flex-col gap-3 overflow-y-auto py-4 ps-3 pe-1.5">
      {entry.subtitle || entry.meta ? (
        <div className="flex flex-col gap-0.5">
          {entry.subtitle ? (
            <p className="text-sm font-medium text-foreground">{entry.subtitle}</p>
          ) : null}
          {entry.meta ? (
            <p className="text-xs text-muted-foreground/70 tabular-nums">{entry.meta}</p>
          ) : null}
        </div>
      ) : null}
      {entry.reports ? (
        entry.reports.map((report) => (
          <div key={report.messageId} className="flex min-w-0 flex-col gap-2">
            {report.text ? (
              <ChatMarkdown
                text={report.text}
                cwd={cwd}
                environmentId={environmentId}
                onOpenFileInPanel={onOpenFile}
                className="text-sm"
              />
            ) : null}
            {report.renders.map((render) => (
              <div key={render.attachmentId} className="html-preview-lane min-w-0">
                <BotHtmlRenderFrame
                  environmentId={environmentId}
                  render={render}
                  messageId={report.messageId}
                  inPanel
                  {...(singleRenderInHeader ? { actionsContainer: headerActionsSlot } : {})}
                />
              </div>
            ))}
          </div>
        ))
      ) : entry.previewKind === "citation" ? (
        <blockquote className="rounded-xl border-l-2 border-foreground/20 bg-foreground/5 px-3.5 py-3 text-sm whitespace-pre-wrap wrap-anywhere text-foreground">
          {entry.body}
        </blockquote>
      ) : entry.markdown ? (
        <ChatMarkdown
          text={entry.body}
          cwd={cwd}
          environmentId={environmentId}
          onOpenFileInPanel={onOpenFile}
          className="text-sm"
        />
      ) : (
        <pre className="rounded-xl bg-foreground/5 px-3.5 py-3 text-xs whitespace-pre-wrap wrap-anywhere text-foreground">
          {entry.body}
        </pre>
      )}
    </div>
  );
}

/**
 * Pluggable registry for right-panel detail views. Adding future views (`browser`, `diff`, `logs`)
 * registers them here without changing shell layout, header chrome, or stack navigation.
 */
export const DETAIL_VIEWS: {
  readonly [K in BotWorkspaceDetailEntry["kind"]]: DetailViewSpec<K>;
} = {
  thread: {
    icon: () => <MessageSquareIcon aria-hidden className="size-3.5 shrink-0" />,
    title: (entry, ctx) => {
      const linked = "viaEnvironmentId" in entry.target ? linkedThreadSurface(entry.target) : null;
      if (linked) return linkedThreadTitle(linked, linked.label);
      return ctx.files.threadShell?.title || entry.title || "Thread";
    },
    headerActions: (entry, ctx) => (
      <IconAction
        label="Open full thread"
        onClick={() => void openFullBotThread(ctx.navigate, entry.target)}
      >
        <ExternalLinkIcon />
      </IconAction>
    ),
    body: (entry, ctx) => {
      const linked = "viaEnvironmentId" in entry.target ? linkedThreadSurface(entry.target) : null;
      if (linked) {
        return <LinkedThread key={linked.id} panelRef={null} surface={linked} visible />;
      }
      if (!ctx.files.threadShell) {
        return <p className="p-4 text-sm text-muted-foreground">This thread is unavailable.</p>;
      }
      return (
        <EmbeddedThreadChat
          key={JSON.stringify([entry.target.environmentId, entry.target.threadId])}
          threadRef={entry.target}
          onOpenFile={ctx.files.openFile}
        />
      );
    },
  },
  file: {
    icon: () => <FileTextIcon aria-hidden className="size-3.5 shrink-0" />,
    title: (entry) => fileBasename(entry.relativePath),
    tooltip: (entry) => entry.relativePath,
    headerActions: (entry, ctx) => (
      <RecentFilesDropdown
        currentPath={entry.relativePath}
        recentFiles={ctx.files.recentFiles}
        onSelect={ctx.files.switchFile}
      />
    ),
    body: (entry, ctx) => {
      const path = entry.relativePath;
      const resolvedCwd =
        ctx.cwd ??
        (isHostPath(path)
          ? path.slice(0, Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\")) + 1)
          : undefined);
      if (!resolvedCwd) {
        return (
          <p role="alert" className="p-4 text-sm text-muted-foreground">
            The workspace folder is unavailable.
          </p>
        );
      }
      return (
        <FilePreviewPanel
          environmentId={ctx.files.ref.environmentId}
          cwd={resolvedCwd}
          projectName={ctx.botName}
          relativePath={resolvePathLinkTarget(path, resolvedCwd)}
          threadRef={ctx.files.ref}
          composerDraftTarget={
            ctx.hasThread
              ? ctx.files.ref
              : DraftId.make(`bot-files:${ctx.files.ref.environmentId}:${ctx.files.ref.threadId}`)
          }
          keybindings={ctx.keybindings}
          availableEditors={ctx.availableEditors}
          openInShortcutEnabled
          revealLine={entry.revealLine ?? 1}
          revealRequestId={entry.revealRequestId}
          onOpenFile={(nextPath) => ctx.files.openFile(nextPath)}
          onNavigateFolder={(nextPath) => ctx.files.openFile(nextPath)}
          folderTrail={undefined}
          onPendingChange={() => undefined}
          selectedFilePending={false}
          workspaceMutationId={null}
        />
      );
    },
  },
  memory: {
    icon: () => <BookOpenIcon aria-hidden className="size-3.5 shrink-0" />,
    title: (entry) => entry.title,
    body: (entry, ctx) => (
      <BotWorkspaceDocDetail
        key={`memory:${entry.name}`}
        environmentId={ctx.files.environmentId}
        botId={ctx.files.botId}
        kind="memory"
        name={entry.name}
        memoryPath={ctx.memoryPath}
        onOpenMemoryEntry={(nextEntry) => ctx.files.openMemory(nextEntry, nextEntry)}
      />
    ),
  },
  skill: {
    icon: () => <WrenchIcon aria-hidden className="size-3.5 shrink-0" />,
    title: (entry) => entry.title,
    body: (entry, ctx) => (
      <BotWorkspaceDocDetail
        key={`${entry.skillKind}:${entry.folder}`}
        environmentId={ctx.files.environmentId}
        botId={ctx.files.botId}
        kind={entry.skillKind}
        name={entry.folder}
        memoryPath={ctx.memoryPath}
      />
    ),
  },
  preview: {
    icon: (entry) =>
      entry.previewKind === "approval" ? (
        <MessageSquareWarningIcon
          aria-hidden
          className="size-3.5 shrink-0 text-warning-foreground"
        />
      ) : entry.previewKind === "citation" ? (
        <QuoteIcon aria-hidden className="size-3.5 shrink-0" />
      ) : (
        <ClockIcon aria-hidden className="size-3.5 shrink-0" />
      ),
    title: (entry) => entry.title,
    headerActions: (entry) =>
      entry.body.trim() ? (
        <MessageCopyButton text={entry.body} label="Copy" size="icon-xs" variant="ghost" />
      ) : null,
    body: (entry, ctx) => (
      <BotWorkspacePreviewDetail
        entry={entry}
        environmentId={ctx.files.environmentId}
        cwd={ctx.cwd}
        onOpenFile={ctx.files.openFile}
        headerActionsSlot={ctx.detailHeaderSlot}
      />
    ),
  },
};

function renderDetailView<K extends BotWorkspaceDetailEntry["kind"]>(
  entry: Extract<BotWorkspaceDetailEntry, { kind: K }>,
  ctx: DetailViewContext,
) {
  const spec = DETAIL_VIEWS[entry.kind] as DetailViewSpec<K>;
  return {
    icon: spec.icon(entry),
    title: spec.title(entry, ctx),
    tooltip: spec.tooltip?.(entry, ctx),
    headerActions: spec.headerActions?.(entry, ctx),
    body: spec.body(entry, ctx),
  };
}

function isEditableOrModalTarget(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  if (target.closest('[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"]')) {
    return true;
  }
  return (
    target instanceof HTMLInputElement ||
    target instanceof HTMLTextAreaElement ||
    target instanceof HTMLSelectElement ||
    (target instanceof HTMLElement && target.isContentEditable) ||
    target.closest('[contenteditable="true"]') !== null
  );
}

export function BotWorkspacePanel(props: {
  readonly files: ReturnType<typeof useBotWorkspace>;
  readonly cwd: string | undefined;
  readonly memoryPath?: string | undefined;
  readonly name: string;
  readonly hasThread: boolean;
  readonly overlay: boolean;
  /** Shown in the header while on the root Work / Profile switcher. */
  readonly workThreadAction: ReactNode;
  readonly titlebarControls: ReactNode;
  readonly onCloseDetail?: () => void;
  readonly onCloseOverlay?: () => void;
  readonly children: ReactNode;
}) {
  const { page, topDetail, pageSelected } = props.files;
  const navigate = useNavigate();
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const config = useAtomValue(serverEnvironment.configValueAtom(props.files.ref.environmentId));
  const [detailHeaderSlot, setDetailHeaderSlot] = useState<HTMLSpanElement | null>(null);

  const detailContext: DetailViewContext = {
    files: props.files,
    cwd: props.cwd,
    memoryPath: props.memoryPath,
    botName: props.name,
    hasThread: props.hasThread,
    navigate,
    keybindings,
    availableEditors: config?.availableEditors ?? [],
    detailHeaderSlot,
  };

  const renderedDetail = topDetail ? renderDetailView(topDetail, detailContext) : null;
  const panelWidth = useBotPanelWidth(props.overlay);

  const handleEscape = useEffectEvent((event: KeyboardEvent) => {
    if (event.key !== "Escape" || event.defaultPrevented) return;
    if (isEditableOrModalTarget(event.target)) return;
    if (topDetail !== null) {
      event.preventDefault();
      props.files.popDetail();
      return;
    }
    if (props.overlay && props.onCloseOverlay) {
      event.preventDefault();
      props.onCloseOverlay();
    }
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- pops the right-panel detail stack or closes the narrow overlay on Escape
  useEffect(() => {
    document.addEventListener("keydown", handleEscape);
    return () => document.removeEventListener("keydown", handleEscape);
  }, []);

  const onResizeKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const step = event.shiftKey ? 48 : 16;
    if (event.key === "ArrowLeft") {
      event.preventDefault();
      panelWidth.setWidth(panelWidth.width + step);
    } else if (event.key === "ArrowRight") {
      event.preventDefault();
      panelWidth.setWidth(panelWidth.width - step);
    } else if (event.key === "Enter") {
      event.preventDefault();
      panelWidth.resetWidth();
    }
  };

  return (
    <>
      {props.overlay ? (
        <div
          aria-hidden="true"
          data-bot-workspace-backdrop=""
          onClick={props.onCloseOverlay}
          className="absolute inset-0 z-20 bg-background/40"
        />
      ) : null}
      <aside
        ref={panelWidth.panelRef}
        className={cn(
          "relative flex w-(--resizable-width) min-w-[300px] shrink-0 flex-col border-l bg-background",
          props.overlay
            ? "absolute inset-y-0 right-0 z-30 max-w-[calc(100%-var(--workspace-titlebar-content-left,0px))] shadow-lg"
            : "max-w-[calc(100%-420px)]",
        )}
        style={{ [RESIZABLE_WIDTH_PROPERTY]: `${panelWidth.width}px` } as CSSProperties}
      >
        {props.overlay ? (
          <span
            ref={panelWidth.insetRef}
            aria-hidden="true"
            className="invisible pointer-events-none absolute h-0 w-[var(--workspace-titlebar-content-left,0px)]"
          />
        ) : null}
        <RightPanelResizeHandle
          handlers={panelWidth.handlers}
          label="Resize workspace"
          tabIndex={0}
          aria-valuenow={panelWidth.width}
          aria-valuemin={MIN_PANEL_WIDTH}
          aria-valuemax={panelWidth.maxWidth}
          onKeyDown={onResizeKeyDown}
        />
        <PaneHeader
          edge="detail"
          className="pr-(--workspace-controls-right) pl-3 after:w-8 after:shrink-0 wco:pr-(--workspace-controls-right)"
        >
          {renderedDetail ? (
            <div className="flex min-w-0 flex-1 items-center gap-1 [-webkit-app-region:no-drag]">
              <IconAction label="Back" onClick={props.files.popDetail}>
                <ArrowLeftIcon />
              </IconAction>
              <span className="flex min-w-0 flex-1 items-center gap-1.5 text-xs font-medium text-foreground">
                <span className="shrink-0 text-muted-foreground">{renderedDetail.icon}</span>
                {renderedDetail.tooltip ? (
                  <SharedTooltipTrigger
                    label={renderedDetail.tooltip}
                    render={<span className="min-w-0 truncate">{renderedDetail.title}</span>}
                  />
                ) : (
                  <span className="min-w-0 truncate">{renderedDetail.title}</span>
                )}
              </span>
              {renderedDetail.headerActions}
              <span ref={setDetailHeaderSlot} className="contents" />
              <IconAction
                label="Close detail"
                onClick={() => {
                  props.files.clearStack();
                  props.onCloseDetail?.();
                }}
              >
                <XIcon />
              </IconAction>
            </div>
          ) : (
            <>
              <div className="flex min-w-0 flex-1 items-center [-webkit-app-region:no-drag]">
                <div
                  role="tablist"
                  aria-label="Workspace"
                  onKeyDown={(event) => {
                    if (
                      !(event.target instanceof HTMLElement) ||
                      event.target.getAttribute("role") !== "tab"
                    )
                      return;
                    const tabs = Array.from(
                      event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]'),
                    );
                    const index = tabs.indexOf(event.target as HTMLButtonElement);
                    const next =
                      event.key === "ArrowRight"
                        ? (index + 1) % tabs.length
                        : event.key === "ArrowLeft"
                          ? (index + tabs.length - 1) % tabs.length
                          : event.key === "Home"
                            ? 0
                            : event.key === "End"
                              ? tabs.length - 1
                              : null;
                    if (next === null) return;
                    event.preventDefault();
                    tabs[next]?.focus();
                    tabs[next]?.click();
                  }}
                  className="inline-flex h-7 items-center gap-0.5 rounded-lg bg-foreground/5 p-0.5"
                >
                  {PAGES.map(({ id, label, Icon }) => {
                    const active = pageSelected && page === id;
                    return (
                      <button
                        key={id}
                        type="button"
                        role="tab"
                        aria-selected={active}
                        tabIndex={active ? 0 : -1}
                        onClick={() => props.files.showPage(id)}
                        className={cn(
                          "flex h-6 cursor-pointer items-center gap-1.5 rounded-md px-2.5 text-xs font-medium transition-colors duration-120 outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
                          active
                            ? "bg-background text-foreground shadow-2xs"
                            : "text-muted-foreground hover:text-foreground",
                        )}
                      >
                        <Icon aria-hidden className="size-3.5 shrink-0" />
                        <span>{label}</span>
                      </button>
                    );
                  })}
                </div>
              </div>
              {props.workThreadAction}
            </>
          )}
          {props.titlebarControls}
        </PaneHeader>
        {renderedDetail ? renderedDetail.body : props.children}
      </aside>
    </>
  );
}
