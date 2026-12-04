import { useAtomValue } from "@effect/atom-react";
import { DraftId } from "../../composerDraftStore";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { ThreadId, type EnvironmentId } from "@t3tools/contracts";
import type { BotWorkspaceTab } from "@t3tools/fork-client/bots";
import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import {
  ExternalLinkIcon,
  FileTextIcon,
  MessageSquareIcon,
  CircleUserRoundIcon,
  LibraryBigIcon,
  ListTodoIcon,
  PanelRightIcon,
  XIcon,
} from "lucide-react";
import { isHostPath } from "@t3tools/shared/path";
import { resolvePathLinkTarget } from "@t3tools/shared/fileLinks";
import FilePreviewPanel from "../../components/files/FilePreviewPanel";
import { RightPanelResizeHandle } from "../../components/preview/RightPanelResizeHandle";
import { RESIZABLE_WIDTH_PROPERTY, useResizableWidth } from "../../hooks/useResizableWidth";
import { selectThreadRightPanelState, useRightPanelStore } from "../../rightPanelStore";
import { primaryServerKeybindingsAtom, serverEnvironment } from "../../state/server";
import { cn } from "../../lib/utils";
import { IconAction } from "../inbox/IconAction";
import { PaneHeader } from "../inbox/PaneHeader";
import { LinkedThread } from "../../components/chat/LinkedThreadPane";
import { linkedThreadSurface, linkedThreadTitle } from "../../linkedThreadSurface";
import { openFullBotThread, type BotThreadTarget } from "./botWorkspacePanelActions";
import { useThreadShell } from "../../state/entities";
import { useEnvironmentShellStatus } from "../../state/shell";
import {
  DEFAULT_BOT_WORKSPACE_VIEW,
  botWorkspaceKey,
  useBotWorkspaceStore,
  withoutMissingThread,
  type BotWorkspaceView,
} from "./botWorkspaceStore";
import { EmbeddedThreadChat } from "../EmbeddedThreadChat";
import { useNavigate } from "@tanstack/react-router";
import { Tooltip, TooltipTrigger, TooltipPopup } from "../../components/ui/tooltip";
import { Toggle } from "../../components/ui/toggle";
import { ScrollArea } from "../../components/ui/scroll-area";

// Matches the chat right panel's tabs so both panels share one header look.
const TAB_CLASS =
  "flex h-6 shrink-0 items-center gap-1.5 rounded-md pl-1.5 text-xs transition-colors duration-120";
const tabStateClass = (active: boolean) =>
  active
    ? "bg-foreground/8 text-foreground"
    : "text-muted-foreground hover:bg-foreground/5 hover:text-foreground";

// A vertical mouse wheel scrolls the tab strip sideways; trackpad swipes stay native.
function attachTabStrip(root: HTMLDivElement | null) {
  const viewport = root?.querySelector<HTMLDivElement>('[data-slot="scroll-area-viewport"]');
  if (!viewport) return;
  const onWheel = (event: WheelEvent) => {
    if (event.ctrlKey || Math.abs(event.deltaX) >= Math.abs(event.deltaY)) return;
    const unit =
      event.deltaMode === WheelEvent.DOM_DELTA_LINE
        ? 16
        : event.deltaMode === WheelEvent.DOM_DELTA_PAGE
          ? viewport.clientWidth
          : 1;
    const before = viewport.scrollLeft;
    viewport.scrollLeft += event.deltaY * unit;
    if (viewport.scrollLeft !== before) event.preventDefault();
  };
  viewport.addEventListener("wheel", onWheel, { passive: false });
  return () => viewport.removeEventListener("wheel", onWheel);
}

const PAGES = [
  { id: "items", label: "Items", Icon: ListTodoIcon },
  { id: "library", label: "Library", Icon: LibraryBigIcon },
  { id: "profile", label: "Profile", Icon: CircleUserRoundIcon },
] as const;

export function useBotWorkspace(
  environmentId: EnvironmentId,
  botId: string,
  workThreadId: string | null,
  cwd: string | undefined,
) {
  // A draft key only owns local UI state; preview assets use the workspace resource branch.
  const threadId = ThreadId.make(workThreadId ?? `bot-files:${botId}`);
  const ref = { environmentId, threadId };
  const panel = useRightPanelStore((state) => selectThreadRightPanelState(state.byThreadKey, ref));
  const key = botWorkspaceKey(environmentId, botId);
  const saved = useBotWorkspaceStore((state) => state.byBot[key]) ?? DEFAULT_BOT_WORKSPACE_VIEW;
  const update = (patch: Partial<BotWorkspaceView>) =>
    useBotWorkspaceStore.getState().update(key, patch);
  // Only a tab carried over from before this mount falls back when its thread is gone; one the
  // user just opened says it is unavailable.
  const [restored, setRestored] = useState(true);
  const savedThread = saved.threadTab;
  const localThread = savedThread && !("viaEnvironmentId" in savedThread) ? savedThread : null;
  const threadShell = useThreadShell(localThread);
  const shellStatus = useEnvironmentShellStatus(localThread?.environmentId ?? null);
  const { surface, page, threadTab, doneShown } = withoutMissingThread(
    saved,
    restored && localThread !== null && shellStatus === "live" && threadShell === null,
  );
  const previousRef = useRef(ref);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- transfer local tabs to the real thread store when the bot starts its first turn
  useEffect(() => {
    const previous = previousRef.current;
    const nextRef = scopeThreadRef(environmentId, threadId);
    previousRef.current = nextRef;
    if (previous.environmentId !== environmentId || previous.threadId === threadId) return;
    const store = useRightPanelStore.getState();
    const old = selectThreadRightPanelState(store.byThreadKey, previous);
    for (const file of old.surfaces) {
      if (file.kind === "file")
        store.openFile(nextRef, file.relativePath, file.revealLine ?? undefined);
    }
    const active = old.surfaces.find((surface) => surface.id === old.activeSurfaceId);
    if (active?.kind === "file") {
      const migrated = selectThreadRightPanelState(
        useRightPanelStore.getState().byThreadKey,
        nextRef,
      );
      const selected = migrated.surfaces.find(
        (surface) => surface.kind === "file" && surface.relativePath === active.relativePath,
      );
      if (selected) store.activateSurface(nextRef, selected.id);
    }
  }, [environmentId, threadId]);
  const files = panel.surfaces.filter((surface) => surface.kind === "file");
  const selected =
    surface === "file" ? (files.find((file) => file.id === panel.activeSurfaceId) ?? null) : null;
  const activeThread = surface === "thread" ? threadTab : null;
  return {
    ref,
    files,
    selected,
    page,
    pageSelected: selected === null && activeThread === null,
    /** Shows the Items, Library or Profile page; without one, the page last shown. */
    showPage: (next?: BotWorkspaceTab) =>
      update(next ? { surface: "page", page: next } : { surface: "page" }),
    threadTab,
    threadShell,
    activeThread,
    openThread: (target: BotThreadTarget) => {
      setRestored(false);
      update({ threadTab: target, surface: "thread" });
    },
    selectThread: () => update({ surface: "thread" }),
    closeThread: () =>
      update({ threadTab: null, ...(surface === "thread" ? { surface: "page" } : {}) }),
    doneShown,
    setDoneShown: (shown: boolean) => update({ doneShown: shown }),
    open: (path: string, line?: number) => {
      useRightPanelStore
        .getState()
        .openFile(ref, cwd ? resolvePathLinkTarget(path, cwd) : path, line);
      update({ surface: "file" });
    },
    select: (id: string) => {
      useRightPanelStore.getState().activateSurface(ref, id);
      update({ surface: "file" });
    },
    close: (id: string) => {
      const index = files.findIndex((file) => file.id === id);
      const remaining = files.filter((file) => file.id !== id);
      useRightPanelStore.getState().closeSurface(ref, id);
      const next = remaining[Math.min(index, remaining.length - 1)];
      if (selected?.id === id) {
        if (next) useRightPanelStore.getState().activateSurface(ref, next.id);
        update({ surface: next ? "file" : "page" });
      }
      return remaining.length;
    },
  };
}

export function BotWorkspacePanel(props: {
  readonly files: ReturnType<typeof useBotWorkspace>;
  readonly cwd: string | undefined;
  readonly name: string;
  readonly hasThread: boolean;
  readonly overlay: boolean;
  readonly onHide: () => void;
  readonly onCloseFile: (id: string) => void;
  readonly children: ReactNode;
}) {
  const { files, selected, ref, threadTab, activeThread, page, pageSelected } = props.files;
  const thread = props.files.threadShell;
  const linked =
    threadTab && "viaEnvironmentId" in threadTab ? linkedThreadSurface(threadTab) : null;
  const navigate = useNavigate();
  const width = useResizableWidth({
    storageKey: "t3code:bots-panel-width",
    defaultWidth: 480,
    minWidth: 280,
    maxWidth: 960,
    edge: "left",
  });
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const config = useAtomValue(serverEnvironment.configValueAtom(ref.environmentId));
  const tabListRef = useRef<HTMLDivElement>(null);
  const activeTabKey = activeThread ? "thread" : pageSelected ? page : selected?.id;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- scrolls the newly active tab's DOM node into the overflowing strip
  useEffect(() => {
    if (activeTabKey === undefined) return;
    tabListRef.current
      ?.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]')
      ?.closest('[role="tablist"] > *')
      ?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [activeTabKey]);
  const path = selected?.relativePath;
  const cwd =
    props.cwd ??
    (path && isHostPath(path)
      ? path.slice(0, Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\")) + 1)
      : undefined);
  return (
    <aside
      className={cn(
        "relative flex w-(--resizable-width) min-w-70 flex-col border-l bg-background",
        props.overlay
          ? "absolute inset-y-0 right-0 z-20 max-w-full shadow-lg"
          : "max-w-[calc(100%-18rem)]",
      )}
      style={{ [RESIZABLE_WIDTH_PROPERTY]: `${width.width}px` } as CSSProperties}
    >
      <RightPanelResizeHandle handlers={width.handlers} label={"Resize workspace"} />
      <PaneHeader edge="detail" className="pr-3">
        <ScrollArea
          ref={attachTabStrip}
          radius="none"
          hideScrollbars
          scrollFade
          className="min-w-0 flex-1"
        >
          <div
            ref={tabListRef}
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
            className="flex h-full w-max items-center gap-1 [-webkit-app-region:no-drag]"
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
                  className={cn(TAB_CLASS, "cursor-pointer pr-2", tabStateClass(active))}
                >
                  <Icon aria-hidden className="size-3.5 shrink-0" />
                  <span>{label}</span>
                </button>
              );
            })}
            {files.map((file) => (
              <div
                key={file.id}
                className={cn(TAB_CLASS, "gap-0.5 pr-0.5", tabStateClass(selected?.id === file.id))}
              >
                <Tooltip>
                  <TooltipTrigger
                    render={
                      <button
                        type="button"
                        role="tab"
                        aria-selected={selected?.id === file.id}
                        tabIndex={selected?.id === file.id ? 0 : -1}
                        onClick={() => props.files.select(file.id)}
                        className="flex max-w-36 cursor-pointer items-center gap-1.5 truncate"
                      />
                    }
                  >
                    <FileTextIcon aria-hidden className="size-3.5 shrink-0" />
                    <span className="truncate">{file.relativePath.split(/[\\/]/).at(-1)}</span>
                  </TooltipTrigger>
                  <TooltipPopup>{file.relativePath}</TooltipPopup>
                </Tooltip>
                <IconAction
                  label={`Close ${file.relativePath}`}
                  onClick={() => props.onCloseFile(file.id)}
                >
                  <XIcon />
                </IconAction>
              </div>
            ))}
            {threadTab ? (
              <div
                className={cn(TAB_CLASS, "gap-0.5 pr-0.5", tabStateClass(activeThread !== null))}
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={activeThread !== null}
                  tabIndex={activeThread ? 0 : -1}
                  onClick={props.files.selectThread}
                  className="flex max-w-36 cursor-pointer items-center gap-1.5 truncate"
                >
                  <MessageSquareIcon aria-hidden className="size-3.5 shrink-0" />
                  <span className="truncate">
                    {linked ? linkedThreadTitle(linked, linked.label) : thread?.title || "Thread"}
                  </span>
                </button>
                <IconAction label="Close thread tab" onClick={props.files.closeThread}>
                  <XIcon />
                </IconAction>
              </div>
            ) : null}
          </div>
        </ScrollArea>
        {activeThread ? (
          <IconAction
            label="Open full thread"
            onClick={() => void openFullBotThread(navigate, activeThread)}
          >
            <ExternalLinkIcon />
          </IconAction>
        ) : null}
        <Tooltip>
          <TooltipTrigger
            render={
              <Toggle
                className="shrink-0 [-webkit-app-region:no-drag]"
                pressed
                onPressedChange={props.onHide}
                aria-label={"Hide workspace"}
                variant="ghost"
                size="sm"
              />
            }
          >
            <PanelRightIcon className="size-4" />
          </TooltipTrigger>
          <TooltipPopup side="bottom">{"Hide workspace"}</TooltipPopup>
        </Tooltip>
      </PaneHeader>
      {activeThread ? (
        linked ? (
          <LinkedThread key={linked.id} panelRef={null} surface={linked} visible />
        ) : thread ? (
          <EmbeddedThreadChat
            key={JSON.stringify([activeThread.environmentId, activeThread.threadId])}
            threadRef={activeThread}
            onOpenFile={props.files.open}
          />
        ) : (
          <p className="p-4 text-sm text-muted-foreground">This thread is unavailable.</p>
        )
      ) : selected ? (
        cwd ? (
          <FilePreviewPanel
            environmentId={ref.environmentId}
            cwd={cwd}
            projectName={props.name}
            relativePath={resolvePathLinkTarget(selected.relativePath, cwd)}
            threadRef={ref}
            composerDraftTarget={
              props.hasThread ? ref : DraftId.make(`bot-files:${ref.environmentId}:${ref.threadId}`)
            }
            keybindings={keybindings}
            availableEditors={config?.availableEditors ?? []}
            openInShortcutEnabled
            revealLine={selected.revealLine}
            revealRequestId={selected.revealRequestId}
            onOpenFile={props.files.open}
            onNavigateFolder={(path) => props.files.open(path)}
            folderTrail={undefined}
            onPendingChange={() => undefined}
            selectedFilePending={false}
            workspaceMutationId={null}
          />
        ) : (
          <p role="alert" className="p-4 text-sm text-muted-foreground">
            {"The workspace folder is unavailable."}
          </p>
        )
      ) : (
        props.children
      )}
    </aside>
  );
}
