import type { ScopedThreadRef } from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import ChatView from "../components/ChatView";
import { BackgroundThreadContext } from "../components/chat/backgroundThread";
import { ComposerHandleContext } from "../composerHandleContext";
import { useDiffPanelStore } from "../diffPanelStore";
import type { SideChatParentPanel } from "../lib/sideChatPane";
import { useRightPanelStore } from "../rightPanelStore";
import { OpenFileInPanelContext } from "./openFileInPanel";

/**
 * The thread's own chat, embedded as a side chat is. Diffs and shell commands need the thread's
 * panel and terminal, so they open the thread. Its file links open through `onOpenFile`, since its
 * own panel is not on screen.
 */
export function EmbeddedThreadChat({
  threadRef,
  onOpenFile,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly onOpenFile: (path: string, line?: number) => void;
}) {
  const navigate = useNavigate();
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
    <div data-side-chat-pane={threadRef.threadId} className="flex min-h-0 flex-1 flex-col">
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
  );
}
