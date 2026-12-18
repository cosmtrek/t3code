import type { EnvironmentId } from "@t3tools/contracts";

import { isFollowUpWaitingOnUser, needsYou } from "../inbox/inboxView";
import type { ForkThreadStatus } from "../threadStatus";
import type { InboxChannelSummary, InboxConversation } from "../types";

/** How many conversations the sidebar's Inbox group lists before "N more". */
export const SIDEBAR_INBOX_ROWS = 3;

export interface AttentionInbox {
  readonly environmentId: EnvironmentId;
  readonly channels: ReadonlyArray<
    Pick<InboxChannelSummary, "id" | "attention"> &
      Partial<Pick<InboxChannelSummary, "name" | "status" | "error">>
  >;
}

export interface AttentionItem {
  readonly environmentId: EnvironmentId;
  readonly channelId: string;
  readonly conversation: InboxConversation;
  /** Set when an open follow-up on this conversation is waiting on user approval or input. */
  readonly followUpState: "approval" | "input" | null;
}

export interface ErroredInboxChannel {
  readonly environmentId: EnvironmentId;
  readonly channelId: string;
  readonly name: string;
  readonly status: InboxChannelSummary["status"];
  readonly error: string | null;
}

export function erroredInboxChannels(
  inboxes: ReadonlyArray<AttentionInbox>,
): ReadonlyArray<ErroredInboxChannel> {
  const errored: ErroredInboxChannel[] = [];
  for (const inbox of inboxes) {
    for (const channel of inbox.channels) {
      const status = channel.status ?? "online";
      const error = channel.error ?? null;
      if (status !== "online" || error !== null) {
        errored.push({
          environmentId: inbox.environmentId,
          channelId: channel.id,
          name: channel.name ?? channel.id,
          status,
          error,
        });
      }
    }
  }
  return errored;
}

export function attentionItems(
  inboxes: ReadonlyArray<AttentionInbox>,
  threadStatuses?: ReadonlyMap<string, ForkThreadStatus>,
): ReadonlyArray<AttentionItem> {
  const ranked: Array<{ readonly item: AttentionItem; readonly rank: number }> = [];
  for (const inbox of inboxes) {
    for (const channel of inbox.channels) {
      if (channel.attention === null) continue;
      const followUpByConversation = new Map<string, "approval" | "input">();
      for (const followUp of channel.attention.followUps ?? []) {
        const candidate: "approval" | "input" | null =
          followUp.awaitingApproval === true
            ? "approval"
            : followUp.threadId !== null
              ? (() => {
                  const status = threadStatuses?.get(`${inbox.environmentId}:${followUp.threadId}`);
                  return status === "approval" || status === "input" ? status : null;
                })()
              : null;
        if (candidate === null) continue;
        const previous = followUpByConversation.get(followUp.conversationId);
        if (previous !== "approval") {
          followUpByConversation.set(followUp.conversationId, candidate);
        }
      }

      const seen = new Set<string>();
      const candidates = [
        ...channel.attention.conversations,
        ...(channel.attention.followUpConversations ?? []),
      ];
      for (const conversation of candidates) {
        if (seen.has(conversation.id)) continue;
        seen.add(conversation.id);
        const followUpState = followUpByConversation.get(conversation.id) ?? null;
        if (!needsYou(conversation, followUpState)) continue;
        ranked.push({
          item: {
            environmentId: inbox.environmentId,
            channelId: channel.id,
            conversation,
            followUpState,
          },
          rank: isFollowUpWaitingOnUser(followUpState)
            ? 0
            : conversation.kind === "dm" && conversation.unread && conversation.muted !== true
              ? 1
              : 2,
        });
      }
    }
  }
  return ranked
    .toSorted(
      (left, right) =>
        left.rank - right.rank ||
        right.item.conversation.lastActivityAt.localeCompare(left.item.conversation.lastActivityAt),
    )
    .map(({ item }) => item);
}
