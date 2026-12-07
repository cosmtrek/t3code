import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { type BotWorkspace } from "@t3tools/fork-client/bots";
import { invalidatesBot } from "@t3tools/fork-client/sse";
import { Link } from "@tanstack/react-router";
import { ThreadId, type EnvironmentId, type ScopedThreadRef } from "@t3tools/contracts";
import {
  CheckIcon,
  CircleAlertIcon,
  CircleDashedIcon,
  CircleDotDashedIcon,
  EllipsisIcon,
  MessageCircleQuestionIcon,
  MessageSquareTextIcon,
  PencilLineIcon,
  ShieldQuestionIcon,
  UserRoundIcon,
  type LucideIcon,
} from "lucide-react";
import { useState, type ReactNode } from "react";

import { resolveForkThreadStatus, type ForkThreadStatus } from "../threadStatus";
import ChatMarkdown from "../../components/ChatMarkdown";
import { Button } from "../../components/ui/button";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../../components/ui/menu";
import { cn } from "../../lib/utils";
import { Collapsed } from "../ui/disclosure";
import { BotCard } from "../bot/BotCard";
import { useFormatTimestamp } from "../presentation";
import {
  useQuietThreadShell,
  useQuietThreadShells,
  useThreadShell,
  useThreadVisibleTurnItems,
} from "../../state/entities";
import { useForkResource } from "../useForkResource";
import type { DelegationDetail, InboxDelegation, InboxMessage, LinkedThread } from "../types";
import {
  followUpMarkerState,
  followUpNeedsYou,
  gistOf,
  nameOrUnknown,
  NEEDS_YOU_STATUSES,
  skippedNotice,
  type FollowUpMarkerState,
} from "./inboxView";
import { ReplyBox, useSendKey } from "./ReplyBox";

/** The sidebar row's status words, icons and colors, so a thread reads the same in both places. */
export const SIDEBAR_STATUS: Readonly<
  Record<Exclude<ForkThreadStatus, "ready">, { label: string; icon: LucideIcon; className: string }>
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
          NEEDS_YOU_STATUSES.has(resolveForkThreadStatus(shell)),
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
  if (shell) return resolveForkThreadStatus(shell);
  return current && thread.status === "running" ? "working" : null;
}

/** A done Agent follow-up's result: the thread's last reply, read only while the drawer shows it. */
function useAgentResult(
  environmentId: EnvironmentId,
  delegation: Pick<InboxDelegation, "handler" | "thread">,
  done: boolean,
) {
  const { handler, thread } = delegation;
  const current = done && !handler && thread?.detachedAt === null && thread.status !== "deleted";
  const items = useThreadVisibleTurnItems(
    current ? scopeThreadRef(environmentId, ThreadId.make(thread.threadId)) : null,
  );
  for (let index = items.length - 1; index >= 0; index -= 1) {
    const item = items[index]!.item;
    if (item.type === "assistant_message" && item.text.trim()) return item.text.trim();
  }
  return null;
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
  const formatTimestamp = useFormatTimestamp();
  const profile = useForkResource<BotWorkspace>(
    handler ? environmentId : null,
    handler ? `/bots/profile?botId=${encodeURIComponent(handler.id)}` : null,
    (event) =>
      handler !== null && handler !== undefined && invalidatesBot(event, handler.id, "profile"),
  );
  const item = profile.data?.items.findLast(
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
          ...SIDEBAR_STATUS[status],
          action: THREAD_ACTIONS[status],
          threadId: thread.threadId,
        }
      : null;
  const state = followUpMarkerState(delegation, status);
  const note = item?.note.trim();
  const instructions = item?.initialInstructions?.trim();
  const agentResult = useAgentResult(environmentId, delegation, state === "done");
  const result =
    state !== "done" ? null : handler ? (note !== instructions ? note : null) : agentResult;
  const progress =
    (state === "done" ? result : note || instructions) ||
    profile.error?.message ||
    (thread?.status === "deleted" ? "The thread was deleted." : null);
  const progressStatus =
    state !== "done" && status && status !== "ready"
      ? SIDEBAR_STATUS[status].label
      : FOLLOW_UP_STATE_WORDS[state];
  const activityAt =
    item?.updatedAt ??
    delegation.settledAt ??
    delegation.lastSentAt ??
    thread?.runCompletedAt ??
    delegation.createdAt;
  const metadata = (label: ReactNode) => (
    <>
      <time dateTime={activityAt}>{formatTimestamp(activityAt)}</time>
      {" · "}
      {label}
    </>
  );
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
    <div className="flex min-h-0 flex-1 flex-col gap-2 p-3">
      {draftReply !== null ? (
        <div className="max-h-3/4 shrink-0 overflow-auto">
          <DraftCard
            key={detail.draftVersion ?? draftReply.text}
            draft={draftReply.text}
            target={draftReply.target}
            meta={metadata(<span className="text-success">Draft</span>)}
            canSend={!sendingOff && detail.canSend}
            onSend={onSendDraft}
            onDiscard={onDiscardDraft}
          />
        </div>
      ) : threadAction !== null ? (
        <BotCard
          icon={<threadAction.icon className="size-3.5" />}
          title={threadAction.label}
          meta={metadata(threadAction.label)}
          footerActions={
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
          }
        />
      ) : null}
      <div className="flex min-h-0 flex-col gap-2 overflow-y-auto [&>*]:shrink-0">
        {origin ? (
          <SourceCard message={origin} onShowMessage={onShowMessage} />
        ) : (
          <p className="px-1 text-xs text-muted-foreground">
            The source message is no longer available.
          </p>
        )}
        {progress || (draftReply === null && threadAction === null) ? (
          <BotCard
            icon={<MessageSquareTextIcon className="size-3.5" />}
            title={result ? "Result" : "Follow-up"}
            meta={metadata(progressStatus)}
          >
            {progress ? (
              <Collapsed>
                {result ? (
                  <ChatMarkdown
                    text={result}
                    cwd={undefined}
                    headingLevelOffset={3}
                    // A reply's headings sit under the card title, so none outranks it.
                    className="text-sm [&_:is(h1,h2,h3)]:text-sm!"
                  />
                ) : (
                  <p className="text-sm leading-relaxed whitespace-pre-wrap wrap-anywhere">
                    {progress}
                  </p>
                )}
              </Collapsed>
            ) : null}
          </BotCard>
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

const SOURCE_CARD =
  "flex min-w-0 flex-col gap-1 rounded-xl bg-foreground/5 px-3.5 py-2.5 text-left";

function SourceCard({
  message,
  onShowMessage,
}: {
  readonly message: InboxMessage;
  readonly onShowMessage?: (() => void) | undefined;
}) {
  const formatTimestamp = useFormatTimestamp();
  const author = nameOrUnknown(message.author.name);
  const timestamp = formatTimestamp(message.createdAt);
  const preview = gistOf(message);
  const content = (
    <>
      <span className="block w-full truncate text-xs text-muted-foreground">
        {author} · <time dateTime={message.createdAt}>{timestamp}</time>
      </span>
      <span className="line-clamp-2 text-sm wrap-anywhere">{preview}</span>
    </>
  );
  return onShowMessage ? (
    <button
      type="button"
      aria-label="Show source message"
      aria-description={`${author} · ${timestamp} ${preview}`}
      className={cn(
        SOURCE_CARD,
        "cursor-pointer outline-none hover:bg-foreground/8 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
      )}
      onClick={onShowMessage}
    >
      {content}
    </button>
  ) : (
    <div className={SOURCE_CARD}>{content}</div>
  );
}

function DraftCard({
  draft,
  target,
  meta,
  canSend,
  onSend,
  onDiscard,
}: {
  readonly draft: string;
  readonly target: string | null;
  readonly meta: ReactNode;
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
        meta={meta}
        canSend={canSend}
        onSend={onSend}
        onDiscard={onDiscard}
      />
    );
  }
  const send = async (settle: boolean) => {
    setSending(true);
    setError(null);
    setError(await onSend(draft, settle));
    setSending(false);
  };
  return (
    <BotCard
      icon={<PencilLineIcon className="size-3.5" />}
      title="Draft reply"
      meta={meta}
      footerActions={
        <>
          <DraftSendMenu
            disabled={!canSend || sending || draft.trim().length === 0}
            onSend={() => void send(false)}
          />
          <Button
            type="button"
            size="xs"
            variant="ghost-muted"
            disabled={sending}
            onClick={onDiscard}
          >
            Discard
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
            disabled={!canSend || sending || draft.trim().length === 0}
            onClick={() => void send(true)}
          >
            <CheckIcon />
            Send and settle
          </Button>
        </>
      }
    >
      {target !== null ? (
        <p className="min-w-0 truncate text-xs text-muted-foreground">{target}</p>
      ) : null}
      <Collapsed>
        <p className="text-sm leading-relaxed whitespace-pre-wrap wrap-anywhere">{draft}</p>
      </Collapsed>
      {error !== null ? <p className="text-xs text-destructive-foreground">{error}</p> : null}
    </BotCard>
  );
}

function DraftSendMenu({
  disabled,
  onSend,
}: {
  readonly disabled: boolean;
  readonly onSend: () => void;
}) {
  return (
    <Menu>
      <MenuTrigger
        render={
          <Button
            type="button"
            size="icon-xs"
            variant="ghost-muted"
            aria-label="More send options"
          />
        }
        disabled={disabled}
      >
        <EllipsisIcon />
      </MenuTrigger>
      <MenuPopup align="end">
        <MenuItem onClick={onSend}>Send</MenuItem>
      </MenuPopup>
    </Menu>
  );
}

/** The thread's draft, editable in place and sent from here. */
function DraftReply({
  draft,
  target,
  meta,
  canSend,
  onSend,
  onDiscard,
}: {
  readonly draft: string;
  readonly target: string | null;
  readonly meta: ReactNode;
  readonly canSend: boolean;
  readonly onSend: (text: string, settle: boolean) => Promise<string | null>;
  readonly onDiscard: () => void;
}) {
  const [text, setText] = useState(draft);
  const sendKey = useSendKey();
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const send = async (settle: boolean) => {
    setSending(true);
    setError(null);
    const failure = await onSend(text, settle);
    setSending(false);
    setError(failure);
  };
  const ready = canSend && !sending && text.trim().length > 0;
  return (
    <BotCard icon={<PencilLineIcon className="size-3.5" />} title="Draft reply" meta={meta}>
      <form
        aria-label="Draft"
        onSubmit={(event) => {
          event.preventDefault();
          if (ready) void send(true);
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
            target !== null ? (
              <p className="truncate text-xs text-muted-foreground">{target}</p>
            ) : null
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
              <DraftSendMenu disabled={!ready} onSend={() => void send(false)} />
            </>
          }
          sending={sending}
          canSend={ready}
          sendAction={
            <Button type="submit" size="xs" disabled={!ready}>
              <CheckIcon />
              Send and settle
            </Button>
          }
        />
      </form>
    </BotCard>
  );
}

export function useInboxThreadStatus(
  threadRef: ScopedThreadRef,
  fallback?: LinkedThread["status"],
) {
  const shell = useThreadShell(threadRef);
  return shell ? resolveForkThreadStatus(shell) : fallback === "running" ? "working" : null;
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
