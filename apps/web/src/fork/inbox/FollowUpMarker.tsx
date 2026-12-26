import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { ThreadId, type EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { BotWorkspace } from "@t3tools/fork-client/bots";
import { invalidatesBot } from "@t3tools/fork-client/sse";
import { Link } from "@tanstack/react-router";
import { MessagesSquareIcon } from "lucide-react";
import { useState } from "react";

import {
  PreviewCard,
  PreviewCardPopup,
  PreviewCardTrigger,
} from "../../components/ui/preview-card";
import { useNowMinute } from "../../hooks/useNowMinute";
import { cn } from "../../lib/utils";
import { useThreadVisibleTurnItems } from "../../state/entities";
import { BotAvatar } from "../bot/BotAvatar";
import type { InboxDelegation } from "../types";
import { useForkResource } from "../useForkResource";
import {
  FOLLOW_UP_STATE_CLASS,
  FOLLOW_UP_STATE_WORDS,
  SIDEBAR_STATUS,
  StatusLabel,
  followUpActivityAt,
  useFollowUpThreadInfo,
} from "./followUpStatus";
import { agoLabel, followUpMarkerState, minuteToMs, type FollowUpMarkerState } from "./inboxView";

const MARKER_CLASS =
  "inline-flex h-6 max-w-full cursor-pointer items-center gap-1.5 rounded-md bg-foreground/5 px-1.5 text-xs text-muted-foreground outline-none transition-colors duration-120 hover:bg-foreground/8 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset";

/** Reads the Agent thread's last reply only while the hover preview is mounted. */
function useAgentPreviewReply(
  environmentId: EnvironmentId,
  delegation: Pick<InboxDelegation, "handler" | "thread">,
  done: boolean,
) {
  const { handler, thread } = delegation;
  const active = done && !handler && thread !== null && thread.status !== "deleted";
  const items = useThreadVisibleTurnItems(
    active ? scopeThreadRef(environmentId, ThreadId.make(thread.threadId)) : null,
  );
  for (let index = items.length - 1; index >= 0; index -= 1) {
    const item = items[index]!.item;
    if (item.type === "assistant_message" && item.text.trim()) return item.text.trim();
  }
  return null;
}

function FollowUpPreviewContent({
  environmentId,
  delegation,
  name,
  state,
  status,
  deleted,
}: {
  readonly environmentId: EnvironmentId;
  readonly delegation: InboxDelegation;
  readonly name: string;
  readonly state: FollowUpMarkerState;
  readonly status: ReturnType<typeof useFollowUpThreadInfo>["status"];
  readonly deleted: boolean;
}) {
  const { handler } = delegation;
  const now = minuteToMs(useNowMinute());
  const profile = useForkResource<BotWorkspace>(
    handler ? environmentId : null,
    handler ? `/bots/profile?botId=${encodeURIComponent(handler.id)}` : null,
    (event) =>
      handler !== null && handler !== undefined && invalidatesBot(event, handler.id, "profile"),
  );
  const item = profile.data?.items.findLast(
    (entry) => entry.followUp?.delegationId === delegation.id,
  );
  const hasResult = state === "done" || state === "ready" || state === "replied";
  const agentReply = useAgentPreviewReply(environmentId, delegation, hasResult);
  const note = item?.note.trim();
  const instructions = item?.initialInstructions?.trim();
  const summary = deleted
    ? "The thread was deleted."
    : handler
      ? (hasResult ? (note !== instructions ? note : null) : note || instructions) ||
        profile.error?.message ||
        delegation.preview
      : (hasResult ? agentReply : null) || delegation.preview;
  const activityAt = followUpActivityAt(delegation, item?.updatedAt);
  const activeSidebar =
    !deleted && state !== "done" && status && status !== "ready"
      ? SIDEBAR_STATUS[status]
      : !deleted && state === "working"
        ? SIDEBAR_STATUS.working
        : null;

  return (
    <div className="w-72 p-3">
      <div className="flex min-w-0 items-center gap-2">
        {handler ? (
          <BotAvatar name={handler.name} size="sm" />
        ) : (
          <MessagesSquareIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
        )}
        <span className="min-w-0 flex-1 truncate text-sm font-medium text-foreground">{name}</span>
        {activeSidebar ? (
          <StatusLabel {...activeSidebar} />
        ) : (
          <span
            className={cn(
              "shrink-0 text-xs",
              deleted ? "text-muted-foreground" : FOLLOW_UP_STATE_CLASS[state],
            )}
          >
            {deleted ? "Deleted" : FOLLOW_UP_STATE_WORDS[state]}
          </span>
        )}
      </div>
      <div className="mt-2 border-t border-border/60 pt-2 text-xs text-muted-foreground">
        {summary ? (
          <p className="line-clamp-3 whitespace-pre-wrap wrap-break-word">{summary}</p>
        ) : null}
        <div className={cn(summary && "mt-1.5", "text-muted-foreground/70 tabular-nums")}>
          {agoLabel(activityAt, now)}
        </div>
      </div>
    </div>
  );
}

export function FollowUpMarker({
  environmentId,
  delegation,
  onOpen,
}: {
  readonly environmentId: EnvironmentId;
  readonly delegation: InboxDelegation;
  readonly onOpen: (delegation: InboxDelegation) => void;
}) {
  const [previewOpen, setPreviewOpen] = useState(false);
  const { status, title, deleted } = useFollowUpThreadInfo(environmentId, delegation);
  const state = followUpMarkerState(delegation, status);
  const { handler, thread } = delegation;
  const name = handler?.name ?? title ?? "Agent";
  const stateLabel = deleted ? "Deleted" : FOLLOW_UP_STATE_WORDS[state];
  const dimmed = state === "done" || deleted;

  const content = (
    <>
      {handler ? (
        <BotAvatar name={handler.name} size="sm" />
      ) : (
        <MessagesSquareIcon aria-hidden className="size-3.5 shrink-0" />
      )}
      <span
        className={cn(
          "max-w-36 truncate",
          dimmed ? "font-normal text-muted-foreground" : "font-medium text-foreground",
        )}
      >
        {name}
      </span>
      <span aria-hidden className="text-muted-foreground/55">
        ·
      </span>
      <span
        className={cn(
          "shrink-0",
          dimmed
            ? "font-normal text-muted-foreground"
            : cn("font-medium", FOLLOW_UP_STATE_CLASS[state]),
        )}
      >
        {stateLabel}
      </span>
    </>
  );

  const ariaLabel = `${name}: ${stateLabel}`;
  const trigger = handler ? (
    <Link
      to="/bots"
      search={{ environmentId, botId: handler.id }}
      aria-label={ariaLabel}
      className={MARKER_CLASS}
      onClick={() => onOpen(delegation)}
    >
      {content}
    </Link>
  ) : thread && !deleted ? (
    <Link
      to="/$environmentId/$threadId"
      params={{ environmentId, threadId: ThreadId.make(thread.threadId) }}
      aria-label={ariaLabel}
      className={MARKER_CLASS}
      onClick={() => onOpen(delegation)}
    >
      {content}
    </Link>
  ) : (
    <button
      type="button"
      disabled
      aria-label={ariaLabel}
      className={cn(
        MARKER_CLASS,
        "cursor-default opacity-70 hover:bg-foreground/5 hover:text-muted-foreground",
      )}
    >
      {content}
    </button>
  );

  return (
    <PreviewCard open={previewOpen} onOpenChange={setPreviewOpen}>
      <PreviewCardTrigger render={trigger} />
      <PreviewCardPopup side="top" align="start" sideOffset={6}>
        {previewOpen ? (
          <FollowUpPreviewContent
            environmentId={environmentId}
            delegation={delegation}
            name={name}
            state={state}
            status={status}
            deleted={deleted}
          />
        ) : null}
      </PreviewCardPopup>
    </PreviewCard>
  );
}
