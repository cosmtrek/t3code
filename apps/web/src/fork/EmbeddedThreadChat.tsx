import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useNavigate } from "@tanstack/react-router";
import { MessageSquareIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import ChatView from "../components/ChatView";
import { BackgroundThreadContext } from "../components/chat/backgroundThread";
import { useComposerThreadDraft } from "../composerDraftStore";
import { ComposerHandleContext } from "../composerHandleContext";
import { useDiffPanelStore } from "../diffPanelStore";
import type { SideChatParentPanel } from "../lib/sideChatPane";
import { cn } from "../lib/utils";
import { useRightPanelStore } from "../rightPanelStore";
import { useQuietThreadShell } from "../state/entities";
import { OpenFileInPanelContext } from "./openFileInPanel";

/**
 * The thread's own chat, embedded inside the Bot Workspace detail stack. Review-first by default:
 * the follow-up composer collapses to a single-line bar until clicked or focused (or while a
 * pending approval/input or active draft requires it). Diffs and shell commands open the full
 * thread; file links push onto the Bot Workspace stack via `onOpenFile`.
 */
export function EmbeddedThreadChat({
  threadRef,
  onOpenFile,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly onOpenFile: (path: string, line?: number) => void;
}) {
  const navigate = useNavigate();
  const containerRef = useRef<HTMLDivElement>(null);
  const [composerExpanded, setComposerExpanded] = useState(false);
  const shell = useQuietThreadShell(threadRef);
  const draft = useComposerThreadDraft(threadRef);
  const hasDraft =
    draft.prompt.trim().length > 0 || draft.images.length > 0 || draft.files.length > 0;
  const needsInteractiveComposer =
    shell?.hasPendingApprovals === true ||
    shell?.hasPendingUserInput === true ||
    shell?.pendingSubagentRequest != null;
  const collapsed = !composerExpanded && !hasDraft && !needsInteractiveComposer;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- focuses the embedded composer editor immediately after expanding from the review-first bar
  useEffect(() => {
    if (!composerExpanded) return;
    const frame = requestAnimationFrame(() => {
      const target = containerRef.current?.querySelector<HTMLElement>(
        '[data-chat-composer-overlay] [contenteditable="true"], [data-chat-composer-overlay] textarea',
      );
      target?.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, [composerExpanded]);

  const openThread = () =>
    void navigate({
      to: "/$environmentId/$threadId",
      params: { environmentId: threadRef.environmentId, threadId: threadRef.threadId },
    });
  const parentPanel: SideChatParentPanel = {
    hostRef: threadRef,
    openToolDiff: (target) => {
      useDiffPanelStore.getState().selectToolCall(threadRef, target);
      useRightPanelStore.getState().open(threadRef, "diff");
      openThread();
    },
    runShellCommand: openThread,
  };
  return (
    <div
      ref={containerRef}
      data-side-chat-pane={threadRef.threadId}
      className={cn(
        "relative flex min-h-0 flex-1 flex-col",
        collapsed && "[&_[data-chat-composer-overlay]]:hidden",
      )}
    >
      <div className="flex min-h-0 flex-1 flex-col">
        <BackgroundThreadContext value>
          <ComposerHandleContext value={null}>
            <OpenFileInPanelContext value={onOpenFile}>
              <ChatView
                environmentId={threadRef.environmentId}
                threadId={threadRef.threadId}
                routeKind="server"
                embedded={parentPanel}
              />
            </OpenFileInPanelContext>
          </ComposerHandleContext>
        </BackgroundThreadContext>
      </div>
      {collapsed ? (
        <div className="shrink-0 border-t bg-background px-3 py-2">
          <button
            type="button"
            onClick={() => setComposerExpanded(true)}
            onFocus={() => setComposerExpanded(true)}
            className="flex h-9 w-full cursor-text items-center gap-2 rounded-xl bg-foreground/5 px-3 text-left text-xs text-muted-foreground transition-colors duration-120 outline-none hover:bg-foreground/8 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
          >
            <MessageSquareIcon aria-hidden className="size-3.5 shrink-0" />
            <span className="min-w-0 flex-1 truncate">Follow up in thread…</span>
          </button>
        </div>
      ) : null}
    </div>
  );
}
