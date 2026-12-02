import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { type BotProfile } from "@t3tools/fork-client/bots";
import { invalidatesBot } from "@t3tools/fork-client/sse";
import { Link } from "@tanstack/react-router";
import { ThreadId, type EnvironmentId, type ScopedThreadRef } from "@t3tools/contracts";
import {
  CheckIcon,
  CircleAlertIcon,
  CircleDashedIcon,
  CircleDotDashedIcon,
  MessageCircleQuestionIcon,
  ShieldQuestionIcon,
  UserRoundIcon,
  type LucideIcon,
} from "lucide-react";
import { useState } from "react";

import { resolveSidebarRowStatus, type SidebarThreadStatus } from "../../components/Sidebar.logic";
import { Button } from "../../components/ui/button";
import { cn } from "../../lib/utils";
import { Collapsed } from "../ui/disclosure";
import { SURFACE } from "../ui/styles";
import { useQuietThreadShell, useQuietThreadShells, useThreadShell } from "../../state/entities";
import { useForkResource } from "../useForkResource";
import type { DelegationDetail, InboxDelegation, LinkedThread } from "../types";
import {
  followUpMarkerState,
  followUpNeedsYou,
  gistOf,
  NEEDS_YOU_STATUSES,
  skippedNotice,
  type FollowUpMarkerState,
} from "./inboxView";
import { ReplyBox, useSendKey } from "./ReplyBox";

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

export function useFollowUpThreadStatus(
  environmentId: EnvironmentId,
  delegation: Pick<InboxDelegation, "handler" | "thread">,
) {
  const { handler, thread } = delegation;
  const current = !handler && thread?.detachedAt === null && thread.status !== "deleted";
  const shell = useQuietThreadShell(
    current ? scopeThreadRef(environmentId, ThreadId.make(thread.threadId)) : null,
  );
  if (shell) return resolveSidebarRowStatus(shell);
  return current && thread.status === "running" ? "working" : null;
}

const THREAD_ACTIONS = {
  approval: "Review approval",
  input: "Answer in thread",
  request: "Review request",
} as const;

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
  readonly draftReply: { readonly text: string; readonly target: string | null } | null;
  readonly sendingOff: boolean;
  readonly onShowMessage?: (() => void) | undefined;
  readonly onSendDraft: (text: string, settle: boolean) => Promise<string | null>;
  readonly onDiscardDraft: () => void;
}) {
  const { delegation } = detail;
  const { handler, thread } = delegation;
  const status = useFollowUpThreadStatus(environmentId, delegation);
  const profile = useForkResource<BotProfile>(
    handler ? environmentId : null,
    handler ? `/bots/profile?botId=${encodeURIComponent(handler.id)}` : null,
    (event) =>
      handler !== null && handler !== undefined && invalidatesBot(event, handler.id, "profile"),
  );
  const item = profile.data?.notebook.items.findLast(
    (entry) => entry.followUp?.delegationId === delegation.id,
  );
  const origin =
    detail.messages.find((message) => message.id === delegation.anchorMessageId) ??
    detail.messages[0];
  const threadAction =
    thread &&
    followUpNeedsYou(delegation, status) &&
    (status === "approval" || status === "input" || status === "request")
      ? {
          label: SIDEBAR_STATUS[status].label,
          action: THREAD_ACTIONS[status],
          threadId: thread.threadId,
        }
      : null;
  const progress =
    item?.note.trim() ||
    item?.initialInstructions?.trim() ||
    profile.error?.message ||
    (thread?.status === "deleted"
      ? "The thread was deleted."
      : // The pinned card already says what waits on the user.
        followUpNeedsYou(delegation, status)
        ? null
        : status && status !== "ready"
          ? SIDEBAR_STATUS[status].label
          : FOLLOW_UP_STATE_WORDS[followUpMarkerState(delegation, status)]);
  const notices = [
    detail.complete
      ? null
      : "These messages run past what T3 Code reads; the thread was given only part of them.",
    detail.rootMissing
      ? "The message this reply thread started from is no longer available."
      : null,
    skippedNotice(detail.skipped),
  ];

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3 p-4">
      {draftReply !== null || threadAction !== null ? (
        <div className="max-h-3/4 shrink-0 overflow-auto">
          {draftReply !== null ? (
            <DraftCard
              key={detail.draftVersion ?? draftReply.text}
              draft={draftReply.text}
              target={draftReply.target}
              canSend={!sendingOff && detail.canSend}
              onSend={onSendDraft}
              onDiscard={onDiscardDraft}
            />
          ) : threadAction !== null ? (
            <section aria-label={threadAction.label} className={SURFACE}>
              <h3 className="text-xs font-medium">{threadAction.label}</h3>
              <div>
                <Button
                  size="xs"
                  render={
                    <Link
                      to="/$environmentId/$threadId"
                      params={{ environmentId, threadId: ThreadId.make(threadAction.threadId) }}
                    />
                  }
                >
                  {threadAction.action}
                </Button>
              </div>
            </section>
          ) : null}
        </div>
      ) : null}
      <div className="flex min-h-0 flex-col gap-2 overflow-auto">
        {origin ? (
          <div className="flex min-w-0 items-center gap-2">
            {onShowMessage ? (
              <Button size="xs" variant="ghost-muted" onClick={onShowMessage}>
                From message
              </Button>
            ) : (
              <span className="shrink-0 text-xs font-medium text-muted-foreground">
                From message
              </span>
            )}
            <span className="truncate text-xs text-muted-foreground">{gistOf(origin)}</span>
          </div>
        ) : null}
        {progress ? (
          <p className="flex min-w-0 gap-2 text-xs text-muted-foreground">
            <span className="shrink-0 font-medium">Latest</span>
            <span className="truncate">{progress}</span>
          </p>
        ) : null}
        {notices.map((notice) =>
          notice ? (
            <p key={notice} className="text-xs text-warning">
              {notice}
            </p>
          ) : null,
        )}
      </div>
    </div>
  );
}

function DraftCard({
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
    <section aria-label="Draft" className={SURFACE}>
      <h3 className="text-xs font-medium">Draft</h3>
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
      aria-label="Draft"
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
          <div className="flex min-w-0 flex-col gap-1">
            <h3 className="text-xs font-medium">Draft</h3>
            {target !== null ? (
              <p className="truncate text-xs text-muted-foreground">{target}</p>
            ) : null}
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
