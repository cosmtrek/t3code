import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { type BotWorkspace } from "@t3tools/fork-client/bots";
import { invalidatesBot } from "@t3tools/fork-client/sse";
import { ThreadId, type EnvironmentId, type ScopedThreadRef } from "@t3tools/contracts";
import {
  CircleAlertIcon,
  CircleDashedIcon,
  CircleDotDashedIcon,
  MessageCircleQuestionIcon,
  MessageSquareTextIcon,
  ShieldQuestionIcon,
  UserRoundIcon,
  type LucideIcon,
} from "lucide-react";
import { type ReactNode } from "react";

import { resolveForkThreadStatus, type ForkThreadStatus } from "../threadStatus";
import ChatMarkdown from "../../components/ChatMarkdown";
import { cn } from "../../lib/utils";
import { Collapsed } from "../ui/disclosure";
import { BotCard } from "../bot/BotCard";
import { useFormatTimestamp } from "../presentation";
import {
  useQuietThreadShell,
  useThreadShell,
  useThreadVisibleTurnItems,
} from "../../state/entities";
import { useForkResource } from "../useForkResource";
import type { DelegationDetail, InboxDelegation, InboxMessage, LinkedThread } from "../types";
import {
  followUpMarkerState,
  gistOf,
  nameOrUnknown,
  skippedNotice,
  type FollowUpMarkerState,
} from "./inboxView";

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

export function useFollowUpThreadStatus(
  environmentId: EnvironmentId,
  delegation: Pick<InboxDelegation, "handler" | "thread">,
) {
  const { handler, thread } = delegation;
  const current = !handler && thread?.detachedAt === null && thread.status !== "deleted";
  const shell = useQuietThreadShell(
    current ? scopeThreadRef(environmentId, ThreadId.make(thread.threadId)) : null,
  );
  const status = shell ? resolveForkThreadStatus(shell) : null;
  if (
    current &&
    thread.status === "failed" &&
    (status === null || status === "ready" || status === "waiting")
  )
    return "failed";
  return status ?? (current && thread.status === "running" ? "working" : null);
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

export function DelegationPane({
  environmentId,
  detail,
  onShowMessage,
}: {
  readonly environmentId: EnvironmentId;
  readonly detail: DelegationDetail;
  readonly onShowMessage?: (() => void) | undefined;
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
      <div className="flex min-h-0 flex-col gap-2 overflow-y-auto [&>*]:shrink-0">
        {origin ? (
          <SourceCard message={origin} onShowMessage={onShowMessage} />
        ) : (
          <p className="px-1 text-xs text-muted-foreground">
            The source message is no longer available.
          </p>
        )}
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
  approval: SIDEBAR_STATUS.approval.label,
  input: SIDEBAR_STATUS.input.label,
  request: SIDEBAR_STATUS.request.label,
  limited: SIDEBAR_STATUS.limited.label,
  failed: SIDEBAR_STATUS.failed.label,
  working: "Working",
  done: "Done",
  delegated: "Delegated",
};
