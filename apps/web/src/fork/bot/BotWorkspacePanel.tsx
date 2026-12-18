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
import { ThreadId, type EnvironmentId } from "@t3tools/contracts";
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
  BOT_PANEL_WIDTHS_STORAGE_KEY,
  BOT_PANEL_WIDTH_TIERS,
  DEFAULT_BOT_WORKSPACE_VIEW,
  botWorkspaceKey,
  useBotWorkspaceStore,
  withoutMissingThread,
  type BotWorkspaceDetailEntry,
  type BotWorkspaceRecentFile,
  type BotWorkspaceView,
  type BotWorkspaceWidthTier,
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

type PersistedWidths = Record<BotWorkspaceWidthTier, number>;

function clampTierWidth(tier: BotWorkspaceWidthTier, value: number): number {
  const { defaultWidth, minWidth, maxWidth } = BOT_PANEL_WIDTH_TIERS[tier];
  if (!Number.isFinite(value)) return defaultWidth;
  return Math.max(minWidth, Math.min(maxWidth, Math.round(value)));
}

function readPersistedWidths(): PersistedWidths {
  const defaults: PersistedWidths = {
    overview: BOT_PANEL_WIDTH_TIERS.overview.defaultWidth,
    detail: BOT_PANEL_WIDTH_TIERS.detail.defaultWidth,
  };
  if (typeof window === "undefined") return defaults;
  try {
    const raw = window.localStorage.getItem(BOT_PANEL_WIDTHS_STORAGE_KEY);
    if (!raw) return defaults;
    const parsed = JSON.parse(raw) as Partial<PersistedWidths> | null;
    if (!parsed || typeof parsed !== "object") return defaults;
    return {
      overview:
        typeof parsed.overview === "number"
          ? clampTierWidth("overview", parsed.overview)
          : defaults.overview,
      detail:
        typeof parsed.detail === "number"
          ? clampTierWidth("detail", parsed.detail)
          : defaults.detail,
    };
  } catch {
    return defaults;
  }
}

function writePersistedWidths(widths: PersistedWidths) {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(BOT_PANEL_WIDTHS_STORAGE_KEY, JSON.stringify(widths));
  } catch {
    // Private mode: width choices last for this session only.
  }
}

function useBotPanelWidth(tier: BotWorkspaceWidthTier) {
  const [widths, setWidths] = useState<PersistedWidths>(readPersistedWidths);
  const bounds = BOT_PANEL_WIDTH_TIERS[tier];
  const currentWidth = clampTierWidth(tier, widths[tier]);

  const commit = useStableCallback((targetTier: BotWorkspaceWidthTier, nextWidth: number) => {
    const clamped = clampTierWidth(targetTier, nextWidth);
    setWidths((previous) => {
      const next = { ...previous, [targetTier]: clamped };
      writePersistedWidths(next);
      return next;
    });
  });

  const drag = useResizeDrag<HTMLElement>((event) => {
    const host = event.currentTarget.parentElement;
    host?.style.setProperty("transition-property", "none");
    const startTier = tier;
    const startWidth = currentWidth;
    const tierBounds = BOT_PANEL_WIDTH_TIERS[startTier];
    return {
      width: startWidth,
      edge: "left",
      bounds: { min: tierBounds.minWidth, max: tierBounds.maxWidth },
      resize(nextWidth) {
        host?.style.setProperty(RESIZABLE_WIDTH_PROPERTY, `${nextWidth}px`);
        return nextWidth;
      },
      finish(finalWidth, moved) {
        if (moved) commit(startTier, finalWidth);
        else host?.style.setProperty(RESIZABLE_WIDTH_PROPERTY, `${startWidth}px`);
      },
      cleanup(committed) {
        host?.style.removeProperty("transition-property");
        if (!committed) host?.style.setProperty(RESIZABLE_WIDTH_PROPERTY, `${startWidth}px`);
      },
    };
  });

  const { refresh } = drag;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reapplies active drag bounds before paint if the tier changes mid-drag
  useLayoutEffect(
    () => refresh({ min: bounds.minWidth, max: bounds.maxWidth }),
    [refresh, bounds.minWidth, bounds.maxWidth],
  );

  return {
    width: currentWidth,
    bounds,
    setWidth: (next: number) => commit(tier, next),
    resetWidth: () => commit(tier, bounds.defaultWidth),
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
}

interface DetailViewSpec<K extends BotWorkspaceDetailEntry["kind"]> {
  readonly widthTier: BotWorkspaceWidthTier;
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
    <div className="min-h-0 flex-1 scrollbar-gutter-both overflow-y-auto px-4 py-4">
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
}: {
  readonly entry: Extract<BotWorkspaceDetailEntry, { kind: "preview" }>;
  readonly environmentId: EnvironmentId;
  readonly cwd: string | undefined;
  readonly onOpenFile: (path: string, line?: number) => void;
}) {
  return (
    <div className="flex min-h-0 flex-1 scrollbar-gutter-both flex-col gap-3 overflow-y-auto px-4 py-4">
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
      {entry.previewKind === "citation" ? (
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
    widthTier: "detail",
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
    widthTier: "detail",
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
    widthTier: "detail",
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
    widthTier: "detail",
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
    widthTier: "detail",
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
    widthTier: spec.widthTier,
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

  const detailContext: DetailViewContext = {
    files: props.files,
    cwd: props.cwd,
    memoryPath: props.memoryPath,
    botName: props.name,
    hasThread: props.hasThread,
    navigate,
    keybindings,
    availableEditors: config?.availableEditors ?? [],
  };

  const renderedDetail = topDetail ? renderDetailView(topDetail, detailContext) : null;
  const widthTier: BotWorkspaceWidthTier = renderedDetail?.widthTier ?? "overview";
  const panelWidth = useBotPanelWidth(widthTier);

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
        data-bot-workspace-tier={widthTier}
        className={cn(
          "relative flex w-(--resizable-width) min-w-[300px] flex-col border-l bg-background transition-[width] duration-150 ease-out",
          props.overlay
            ? "absolute inset-y-0 right-0 z-30 max-w-[calc(100%-var(--workspace-titlebar-content-left))] shadow-lg"
            : "max-w-[calc(100%-420px)]",
        )}
        style={{ [RESIZABLE_WIDTH_PROPERTY]: `${panelWidth.width}px` } as CSSProperties}
      >
        <RightPanelResizeHandle
          handlers={panelWidth.handlers}
          label="Resize workspace"
          tabIndex={0}
          aria-valuenow={panelWidth.width}
          aria-valuemin={panelWidth.bounds.minWidth}
          aria-valuemax={panelWidth.bounds.maxWidth}
          onKeyDown={onResizeKeyDown}
        />
        <PaneHeader
          edge="detail"
          className="pr-(--workspace-controls-right) after:w-8 after:shrink-0 wco:pr-(--workspace-controls-right)"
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
