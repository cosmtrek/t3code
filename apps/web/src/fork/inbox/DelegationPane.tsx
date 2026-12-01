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
import { Badge } from "../../components/ui/badge";
import { Button } from "../../components/ui/button";
import { cn } from "../../lib/utils";
import { useFormatTimestamp } from "../presentation";
import { Collapsed } from "../ui/disclosure";
import { CARD, CARD_ROW, SURFACE } from "../ui/styles";
import { useQuietThreadShells, useThreadShell, useThreadStatus } from "../../state/entities";
import { EmbeddedThreadChat } from "../EmbeddedThreadChat";
import { useForkResource } from "../useForkResource";
import type { DelegationDetail, InboxDelegation, InboxMessage, LinkedThread } from "../types";
import { gistOf, nameOrUnknown, skippedNotice, type FollowUpMarkerState } from "./inboxView";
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
  onShowMessage,
  onSendDraft,
  onDiscardDraft,
}: {
  readonly environmentId: EnvironmentId;
  readonly detail: DelegationDetail;
  /** The draft as it would go out, and where; null without one. */
  readonly draftReply: { readonly text: string; readonly target: string | null } | null;
  readonly sendingOff: boolean;
  /** Scrolls the chat to the follow-up's first message; absent without the chat beside it. */
  readonly onShowMessage?: (() => void) | undefined;
  /** Sends the reply, then settles the follow-up when asked; resolves with the error to show. */
  readonly onSendDraft: (text: string, settle: boolean) => Promise<string | null>;
  readonly onDiscardDraft: () => void;
}) {
  const thread = detail.delegation.thread;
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

      {detail.delegation.handler ? (
        <BotFollowUp
          environmentId={environmentId}
          detail={detail}
          draftReply={draftReply}
          canSend={!sendingOff && detail.canSend}
          onShowMessage={onShowMessage}
          onSendDraft={onSendDraft}
          onDiscardDraft={onDiscardDraft}
        />
      ) : (
        <>
          {draftReply !== null ? (
            // A draft the thread rewrites replaces what the user had changed.
            <DraftReply
              key={detail.draftVersion ?? draftReply.text}
              className={cn(LANE, "border-b border-border/70 py-3")}
              draft={draftReply.text}
              target={draftReply.target}
              canSend={!sendingOff && detail.canSend}
              onSend={onSendDraft}
              onDiscard={onDiscardDraft}
            />
          ) : null}
          {thread?.status === "deleted" ? (
            <DeletedThreadNotice />
          ) : thread !== null ? (
            <DelegationThreadChat
              threadRef={scopeThreadRef(environmentId, ThreadId.make(thread.threadId))}
            />
          ) : null}
        </>
      )}
    </div>
  );
}

function DeletedThreadNotice() {
  return <p className={cn(LANE, "py-3 text-sm text-muted-foreground")}>The thread was deleted.</p>;
}

function DelegationThreadChat({ threadRef }: { readonly threadRef: ScopedThreadRef }) {
  const status = useThreadStatus(threadRef);
  return status === "deleted" ? (
    <DeletedThreadNotice />
  ) : (
    <EmbeddedThreadChat threadRef={threadRef} />
  );
}

export function BotFollowUpBadge({
  delegation,
  hasDraft,
  paused,
}: {
  readonly delegation: Pick<InboxDelegation, "handlerStatus" | "settledAt">;
  readonly hasDraft: boolean;
  readonly paused?: boolean | undefined;
}) {
  if (hasDraft) {
    return (
      <Badge size="sm" variant="warning">
        <span aria-hidden className="size-1.5 rounded-full bg-current" />
        Needs you
      </Badge>
    );
  }
  if (delegation.settledAt !== null || delegation.handlerStatus === "done") {
    return (
      <Badge size="sm" variant="secondary">
        Done
      </Badge>
    );
  }
  if (paused || delegation.handlerStatus === "waiting") {
    return (
      <Badge size="sm" variant="secondary">
        {paused ? "Paused" : "Waiting"}
      </Badge>
    );
  }
  return (
    <Badge size="sm" variant="info">
      Working
    </Badge>
  );
}

/** A Bot follow-up: where it came from, what waits on the user, and its latest brief. */
function BotFollowUp({
  environmentId,
  detail,
  draftReply,
  canSend,
  onShowMessage,
  onSendDraft,
  onDiscardDraft,
}: {
  readonly environmentId: EnvironmentId;
  readonly detail: DelegationDetail;
  readonly draftReply: { readonly text: string; readonly target: string | null } | null;
  readonly canSend: boolean;
  readonly onShowMessage?: (() => void) | undefined;
  readonly onSendDraft: (text: string, settle: boolean) => Promise<string | null>;
  readonly onDiscardDraft: () => void;
}) {
  const formatTimestamp = useFormatTimestamp();
  const { delegation } = detail;
  const bot = delegation.handler!;
  const profile = useForkResource<BotProfile>(
    environmentId,
    `/bots/profile?botId=${encodeURIComponent(bot.id)}`,
    (event) => invalidatesBot(event, bot.id, "profile"),
  );
  const item = profile.data?.notebook.items.findLast(
    (entry) => entry.followUp?.delegationId === delegation.id,
  );
  const linked = delegation.thread
    ? [delegation.thread, ...detail.previousThreads]
    : detail.previousThreads;
  const workers =
    profile.data?.notebook.threads.filter((thread) => thread.itemId === item?.id) ?? [];
  const origin =
    detail.messages.find((message) => message.id === delegation.anchorMessageId) ??
    detail.messages[0];
  const progress = item?.note.trim();
  const pickedUp = !progress || progress === item?.initialInstructions;

  return (
    <div className="min-h-0 flex-1 overflow-auto px-4 py-4">
      <div className="flex flex-col gap-5">
        {origin ? (
          <PanelSection title="From message">
            <FromMessage
              message={origin}
              more={detail.messages.length - 1}
              onShow={onShowMessage}
            />
          </PanelSection>
        ) : null}

        {draftReply !== null ? (
          <BotDraft
            key={detail.draftVersion ?? draftReply.text}
            draft={draftReply.text}
            target={draftReply.target}
            canSend={canSend}
            onSend={onSendDraft}
            onDiscard={onDiscardDraft}
          />
        ) : null}

        {item || profile.error ? (
          <PanelSection title="Latest brief">
            {item ? (
              <div className={SURFACE}>
                {pickedUp ? <p className="text-xs text-muted-foreground/70">Picked up</p> : null}
                {(pickedUp ? item.initialInstructions : progress) ? (
                  <Collapsed>
                    <p
                      className={cn(
                        "text-sm whitespace-pre-wrap wrap-anywhere",
                        pickedUp ? "text-muted-foreground/70" : "text-muted-foreground",
                      )}
                    >
                      {pickedUp ? item.initialInstructions : progress}
                    </p>
                  </Collapsed>
                ) : null}
                <time
                  dateTime={item.updatedAt}
                  className="text-xs text-muted-foreground/70 tabular-nums"
                >
                  {formatTimestamp(item.updatedAt)}
                </time>
              </div>
            ) : (
              <p className="text-xs text-muted-foreground">{profile.error?.message}</p>
            )}
          </PanelSection>
        ) : null}

        {linked.length || workers.length ? (
          <PanelSection title="Threads">
            <ul aria-label="Follow-up threads" className={CARD}>
              {linked.map((thread) => (
                <li key={thread.threadId}>
                  {thread.status === "deleted" ? (
                    <span className={cn(CARD_ROW, "text-sm text-muted-foreground")}>
                      <span className="min-w-0 flex-1 truncate">
                        {thread.title ?? "Agent thread"}
                      </span>
                    </span>
                  ) : (
                    <Link
                      className={cn(CARD_ROW, "text-sm")}
                      to="/$environmentId/$threadId"
                      params={{ environmentId, threadId: ThreadId.make(thread.threadId) }}
                    >
                      <span className="min-w-0 flex-1 truncate">
                        {thread.title ?? "Agent thread"}
                      </span>
                      <ThreadStatus environmentId={environmentId} thread={thread} />
                    </Link>
                  )}
                </li>
              ))}
              {workers.map((thread) => (
                <li key={thread.threadId}>
                  <Link
                    className={cn(CARD_ROW, "text-sm")}
                    to="/$environmentId/$threadId"
                    params={{ environmentId, threadId: ThreadId.make(thread.threadId) }}
                  >
                    <span className="min-w-0 flex-1 truncate">
                      {thread.title ?? "Worker thread"}
                    </span>
                    <span className="shrink-0 text-xs text-muted-foreground">
                      {thread.takenOver
                        ? "Taken over"
                        : botNotebookThreadState(thread.status) === "active"
                          ? "Working"
                          : botNotebookThreadState(thread.status) === "stopped"
                            ? "Stopped"
                            : "Finished"}
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          </PanelSection>
        ) : null}
      </div>
    </div>
  );
}

function PanelSection({
  title,
  children,
}: {
  readonly title: string;
  readonly children: ReactNode;
}) {
  return (
    <section aria-label={title} className="flex min-w-0 flex-col gap-1.5">
      <h3 className="text-xs font-medium text-muted-foreground">{title}</h3>
      {children}
    </section>
  );
}

/** The message the follow-up started from; the whole card takes the chat back to it. */
function FromMessage({
  message,
  more,
  onShow,
}: {
  readonly message: InboxMessage;
  readonly more: number;
  readonly onShow?: (() => void) | undefined;
}) {
  const formatTimestamp = useFormatTimestamp();
  const content = (
    <>
      <span className="flex min-w-0 items-baseline gap-2 text-xs">
        <span className="truncate font-medium text-foreground">
          {nameOrUnknown(message.author.name)}
        </span>
        <time
          dateTime={message.createdAt}
          className="shrink-0 text-muted-foreground/70 tabular-nums"
        >
          {formatTimestamp(message.createdAt)}
        </time>
      </span>
      <span className="line-clamp-3 text-sm text-muted-foreground wrap-anywhere">
        {gistOf(message)}
      </span>
      {more > 0 ? (
        <span className="text-xs text-muted-foreground/70">
          {more === 1 ? "and 1 more message" : `and ${more} more messages`}
        </span>
      ) : null}
    </>
  );
  return onShow ? (
    <button
      type="button"
      className={cn(
        SURFACE,
        "cursor-pointer gap-1 text-left transition-colors duration-120 outline-none hover:bg-foreground/8 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
      )}
      onClick={onShow}
    >
      {content}
    </button>
  ) : (
    <div className={cn(SURFACE, "gap-1")}>{content}</div>
  );
}

/** The bot's draft as an approval: read it, then send it, edit it in the reply box, or drop it. */
function BotDraft({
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
  const [editing, setEditing] = useState(false);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (editing) {
    return (
      <DraftReply
        draft={draft}
        target={target}
        canSend={canSend}
        onSend={onSend}
        onDiscard={onDiscard}
        hideNeedsYou
      />
    );
  }
  const send = async () => {
    setSending(true);
    setError(null);
    setError(await onSend(draft, false));
    setSending(false);
  };
  return (
    <section aria-label="Draft reply" className={SURFACE}>
      {target !== null ? (
        <h3 className="min-w-0 truncate text-xs text-muted-foreground">{target}</h3>
      ) : null}
      <Collapsed>
        <p className="text-sm whitespace-pre-wrap wrap-anywhere">{draft}</p>
      </Collapsed>
      {error !== null ? <p className="text-xs text-destructive-foreground">{error}</p> : null}
      <div className="flex flex-wrap items-center gap-1">
        <Button
          type="button"
          size="xs"
          disabled={!canSend || sending || draft.trim().length === 0}
          onClick={() => void send()}
        >
          Send
        </Button>
        <Button
          type="button"
          size="xs"
          variant="ghost-muted"
          disabled={sending}
          onClick={() => setEditing(true)}
        >
          Edit
        </Button>
        <Button
          type="button"
          size="xs"
          variant="ghost-muted"
          disabled={sending}
          onClick={onDiscard}
        >
          Discard
        </Button>
      </div>
    </section>
  );
}

/** The chat's lanes, so the draft lines up with the messages and the timeline keeps its gutter. */
const LANE = "px-3 sm:px-12";

/** The thread's draft, editable in place and sent from here. */
function DraftReply({
  hideNeedsYou = false,
  className,
  draft,
  target,
  canSend,
  onSend,
  onDiscard,
}: {
  readonly className?: string;
  readonly hideNeedsYou?: boolean;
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
      className={cn("shrink-0", className)}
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
          hideNeedsYou && target === null ? undefined : (
            <div className="flex min-w-0 flex-col gap-1">
              {hideNeedsYou ? null : (
                <h3 className="text-2xs text-muted-foreground/70">Needs you</h3>
              )}
              {target !== null ? (
                <p className="truncate text-xs text-muted-foreground">{target}</p>
              ) : null}
            </div>
          )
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

export const FOLLOW_UP_STATE_WORDS: Readonly<Record<FollowUpMarkerState, string>> = {
  "needs-you": "Needs you",
  working: "Working",
  done: "Done",
  delegated: "Delegated",
};

/** A follow-up state as one word: Working in the sidebar's blue, Needs you led by a primary dot. */
export function FollowUpStateWord({
  state,
  label = FOLLOW_UP_STATE_WORDS[state],
}: {
  readonly state: FollowUpMarkerState;
  readonly label?: string | undefined;
}) {
  return (
    <span
      className={cn(
        "inline-flex shrink-0 items-center gap-1.5",
        state === "needs-you"
          ? "font-medium text-foreground"
          : state === "working"
            ? "text-info-foreground"
            : "text-muted-foreground",
      )}
    >
      {state === "needs-you" ? (
        <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-primary" />
      ) : null}
      {label}
    </span>
  );
}
