import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { botNotebookThreadState, type BotProfile } from "@t3tools/fork-client/bots";
import { invalidatesBot } from "@t3tools/fork-client/sse";
import { Link } from "@tanstack/react-router";
import { ThreadId, type EnvironmentId, type ScopedThreadRef } from "@t3tools/contracts";
import {
  ArchiveIcon,
  CheckIcon,
  CircleAlertIcon,
  CircleDashedIcon,
  CircleDotDashedIcon,
  MessageCircleQuestionIcon,
  ShieldQuestionIcon,
  Trash2Icon,
  UserRoundIcon,
  type LucideIcon,
} from "lucide-react";
import { useState, type ReactNode } from "react";

import { resolveSidebarRowStatus, type SidebarThreadStatus } from "../../components/Sidebar.logic";
import { Button } from "../../components/ui/button";
import { cn } from "../../lib/utils";
import { useQuietThreadShells, useThreadShell } from "../../state/entities";
import { EmbeddedThreadChat } from "../EmbeddedThreadChat";
import { useForkResource } from "../useForkResource";
import type { DelegationDetail, LinkedThread } from "../types";
import { skippedNotice } from "./inboxView";
import { ReplyBox, useSendKey } from "./ReplyBox";

/** The sidebar's words, for when the thread is not in this client's sidebar state. */
const THREAD_STATUS_LABELS: Readonly<
  Record<LinkedThread["status"], { label: string; icon: LucideIcon } | null>
> = {
  running: null,
  idle: null,
  archived: { label: "Archived", icon: ArchiveIcon },
  deleted: { label: "Thread deleted", icon: Trash2Icon },
  unknown: null,
};

/** The sidebar row's status words, icons and colors, so a thread reads the same in both places. */
export const SIDEBAR_STATUS: Readonly<
  Record<
    Exclude<SidebarThreadStatus, "ready">,
    { label: string; icon: LucideIcon; className: string }
  >
> = {
  preparing: { label: "Setting up", icon: CircleDashedIcon, className: "text-info-foreground" },
  working: { label: "Working", icon: CircleDashedIcon, className: "text-info-foreground" },
  waiting: { label: "Waiting", icon: CircleDotDashedIcon, className: "text-muted-foreground" },
  approval: { label: "Approval", icon: ShieldQuestionIcon, className: "text-warning-foreground" },
  input: {
    label: "Input",
    icon: MessageCircleQuestionIcon,
    className: "text-indigo-600 dark:text-indigo-300",
  },
  request: { label: "Request", icon: UserRoundIcon, className: "text-guest-foreground" },
  limited: { label: "Limited", icon: CircleAlertIcon, className: "text-warning-foreground" },
  failed: { label: "Failed", icon: CircleAlertIcon, className: "text-error-foreground" },
};

/** Thread states that wait on the user: the list ranks them as Needs you and shows only these. */
export const NEEDS_YOU_STATUSES: ReadonlySet<SidebarThreadStatus> = new Set([
  "approval",
  "input",
  "request",
  "limited",
  "failed",
]);

/** The environment's threads that wait on the user, by thread ID. */
export function useBlockedThreadIds(environmentId: EnvironmentId): ReadonlySet<string> {
  const shells = useQuietThreadShells();
  return new Set(
    shells
      .filter(
        (shell) =>
          shell.environmentId === environmentId &&
          NEEDS_YOU_STATUSES.has(resolveSidebarRowStatus(shell)),
      )
      .map((shell) => shell.id as string),
  );
}

/**
 * A delegation: the reply the thread drafted, over the thread itself. The delegated messages are
 * in the conversation beside it, and the conversation with the agent is the thread's own chat, so
 * its findings, requests, approvals and launched threads show as they do everywhere else.
 */
export function DelegationPane({
  environmentId,
  detail,
  draftReply,
  sendingOff,
  botPaused,
  onSendDraft,
  onDiscardDraft,
}: {
  readonly environmentId: EnvironmentId;
  readonly detail: DelegationDetail;
  /** The draft as it would go out, and where; null without one. */
  readonly draftReply: { readonly text: string; readonly target: string | null } | null;
  readonly sendingOff: boolean;
  readonly botPaused?: boolean | undefined;
  /** Sends the reply, then settles the follow-up when asked; resolves with the error to show. */
  readonly onSendDraft: (text: string, settle: boolean) => Promise<string | null>;
  readonly onDiscardDraft: () => void;
}) {
  const thread = detail.delegation.thread;
  const live = thread !== null && thread.status !== "deleted" ? thread : null;
  const threadRef = live ? scopeThreadRef(environmentId, ThreadId.make(live.threadId)) : null;
  const shell = useThreadShell(threadRef);
  const notices = [
    detail.complete
      ? null
      : "These messages run past what T3 Code reads; the thread was given only part of them.",
    detail.rootMissing
      ? "The message this reply thread started from is no longer available."
      : null,
    skippedNotice(detail.skipped),
  ].filter((notice) => notice !== null);
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {notices.map((notice) => (
        <p key={notice} className={cn(LANE, "shrink-0 pt-2 text-xs text-warning")}>
          {notice}
        </p>
      ))}

      {draftReply !== null ? (
        // A draft the thread rewrites replaces what the user had changed.
        <DraftReply
          key={detail.draftVersion ?? draftReply.text}
          draft={draftReply.text}
          target={draftReply.target}
          canSend={!sendingOff && detail.canSend}
          onSend={onSendDraft}
          onDiscard={onDiscardDraft}
        />
      ) : null}

      {detail.delegation.handler ? (
        <BotFollowUp environmentId={environmentId} detail={detail} paused={botPaused} />
      ) : threadRef !== null && shell !== null ? (
        <EmbeddedThreadChat threadRef={threadRef} />
      ) : (
        <p className={cn(LANE, "py-3 text-sm text-muted-foreground")}>
          {thread === null ? "No thread yet." : "The thread was deleted."}
        </p>
      )}
    </div>
  );
}

type ProfileItem = BotProfile["notebook"]["items"][number] & {
  readonly followUp?: { readonly delegationId: string };
};

function BotFollowUp({
  environmentId,
  detail,
  paused,
}: {
  readonly environmentId: EnvironmentId;
  readonly detail: DelegationDetail;
  readonly paused?: boolean | undefined;
}) {
  const { delegation } = detail;
  const botId = delegation.handler!.id;
  const profile = useForkResource<BotProfile>(
    environmentId,
    `/bots/profile?botId=${encodeURIComponent(botId)}`,
    (event) => invalidatesBot(event, botId, "profile"),
  );
  const item = profile.data?.notebook.items.findLast(
    (entry: ProfileItem) => entry.followUp?.delegationId === delegation.id,
  );
  const linked = delegation.thread
    ? [delegation.thread, ...detail.previousThreads]
    : detail.previousThreads;
  const workers =
    profile.data?.notebook.threads.filter((thread) => thread.itemId === item?.id) ?? [];
  const progress =
    delegation.settledAt !== null
      ? "Settled"
      : paused
        ? "Paused"
        : item?.status === "done"
          ? "Done"
          : item?.status === "waiting"
            ? "Waiting"
            : "In progress";

  return (
    <div className={cn(LANE, "min-h-0 overflow-auto py-3")}>
      <div className="flex items-center justify-between gap-2">
        <p className="text-sm font-medium">{progress}</p>
        <Button
          size="xs"
          variant="outline"
          render={<Link to="/bots" search={{ environmentId, botId }} />}
        >
          Open Bot
        </Button>
      </div>
      {item?.note ? <p className="mt-1 text-sm text-muted-foreground">{item.note}</p> : null}
      {profile.error ? (
        <p className="mt-1 text-xs text-muted-foreground">{profile.error.message}</p>
      ) : null}
      {linked.length || workers.length ? (
        <ul aria-label="Follow-up threads" className="mt-2 space-y-1">
          {linked.map((thread) => (
            <li key={thread.threadId} className="flex items-center justify-between gap-2">
              {thread.status === "deleted" ? (
                <span className="truncate text-sm text-muted-foreground">
                  {thread.title ?? "Agent thread"}
                </span>
              ) : (
                <Link
                  className="truncate text-sm underline-offset-4 hover:underline"
                  to="/$environmentId/$threadId"
                  params={{ environmentId, threadId: ThreadId.make(thread.threadId) }}
                >
                  {thread.title ?? "Agent thread"}
                </Link>
              )}
              <ThreadStatus environmentId={environmentId} thread={thread} />
            </li>
          ))}
          {workers.map((thread) => (
            <li key={thread.threadId} className="flex items-center justify-between gap-2">
              <Link
                className="truncate text-sm underline-offset-4 hover:underline"
                to="/$environmentId/$threadId"
                params={{ environmentId, threadId: ThreadId.make(thread.threadId) }}
              >
                {thread.title ?? "Worker thread"}
              </Link>
              <span className="shrink-0 text-xs text-muted-foreground">
                {thread.takenOver
                  ? "Taken over"
                  : botNotebookThreadState(thread.status) === "active"
                    ? "Working"
                    : botNotebookThreadState(thread.status) === "stopped"
                      ? "Stopped"
                      : "Finished"}
              </span>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

/** The chat's lanes, so the draft lines up with the messages and the timeline keeps its gutter. */
const LANE = "px-3 sm:px-12";

/** The thread's draft, editable in place and sent from here. */
function DraftReply({
  draft,
  target,
  canSend,
  onSend,
  onDiscard,
}: {
  readonly draft: string;
  readonly target: string | null;
  readonly canSend: boolean;
  readonly onSend: (text: string, settle: boolean) => Promise<string | null>;
  readonly onDiscard: () => void;
}) {
  const [text, setText] = useState(draft);
  const sendKey = useSendKey();
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const send = async (settle = false) => {
    setSending(true);
    setError(null);
    const failure = await onSend(text, settle);
    setSending(false);
    setError(failure);
  };
  const ready = canSend && !sending && text.trim().length > 0;
  return (
    <form
      className={cn(LANE, "shrink-0 border-b border-border/70 py-3")}
      onSubmit={(event) => {
        event.preventDefault();
        if (ready) void send();
      }}
    >
      <ReplyBox
        aria-label="Draft reply"
        value={text}
        disabled={sending}
        onChange={(event) => setText(event.target.value)}
        onKeyDown={(event) => {
          if (sendKey.isSend(event)) {
            event.preventDefault();
            event.currentTarget.form?.requestSubmit();
          }
        }}
        above={
          <div className="flex min-w-0 items-center gap-2 text-xs text-muted-foreground">
            <h3 className="shrink-0 font-medium">Draft reply</h3>
            {target !== null ? <p className="min-w-0 truncate">{target}</p> : null}
          </div>
        }
        status={
          error !== null ? <span className="text-destructive-foreground">{error}</span> : null
        }
        actions={
          <>
            <Button
              type="button"
              size="xs"
              variant="ghost-muted"
              disabled={sending}
              onClick={onDiscard}
            >
              Discard
            </Button>
            {/* Sending alone keeps the follow-up open: "looking into it" ends nothing. */}
            <Button
              type="button"
              size="xs"
              variant="outline"
              disabled={!ready}
              onClick={() => void send(true)}
            >
              <CheckIcon />
              Send and settle
            </Button>
          </>
        }
        sending={sending}
        canSend={ready}
      />
    </form>
  );
}

export function useInboxThreadStatus(
  threadRef: ScopedThreadRef,
  fallback?: LinkedThread["status"],
) {
  const shell = useThreadShell(threadRef);
  return shell ? resolveSidebarRowStatus(shell) : fallback === "running" ? "working" : null;
}

/**
 * The thread's status as the sidebar shows it, live from this client's thread state. A finished
 * thread shows `fallback` instead: the inbox marks unseen results itself, so "Done" is noise.
 */
export function ThreadStatus({
  environmentId,
  thread,
  fallback = null,
  onlyNeedsYou = false,
}: {
  readonly environmentId: EnvironmentId;
  readonly thread: LinkedThread;
  readonly fallback?: ReactNode;
  /** Show only a state that waits on the user, else the fallback. */
  readonly onlyNeedsYou?: boolean;
}) {
  const status = useInboxThreadStatus(
    scopeThreadRef(environmentId, ThreadId.make(thread.threadId)),
    thread.status,
  );
  if (onlyNeedsYou) {
    if (status === null || !NEEDS_YOU_STATUSES.has(status)) return fallback;
  }
  if (status !== null && status !== "ready") {
    const { label, icon, className } = SIDEBAR_STATUS[status];
    return <StatusLabel icon={icon} label={label} className={className} />;
  }
  const known = THREAD_STATUS_LABELS[thread.status];
  if (known === null) return fallback;
  return <StatusLabel icon={known.icon} label={known.label} className="text-muted-foreground" />;
}

/** Every delegation status draws as one icon and one word, so a column of them lines up. */
export function StatusLabel({
  icon: Icon,
  label,
  className,
}: {
  readonly icon: LucideIcon;
  readonly label: string;
  readonly className: string;
}) {
  return (
    <span className={cn("inline-flex shrink-0 items-center gap-1 text-xs font-medium", className)}>
      <Icon aria-hidden className="size-3 shrink-0" />
      {label}
    </span>
  );
}
