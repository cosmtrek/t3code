import type { EnvironmentId } from "@t3tools/contracts";

import { needsYou } from "../inbox/inboxView";
import type { InboxChannelSummary, InboxConversation } from "../types";

/** How many conversations the sidebar's Inbox group lists before "N more". */
export const SIDEBAR_INBOX_ROWS = 3;

export interface AttentionInbox {
  readonly environmentId: EnvironmentId;
  readonly channels: ReadonlyArray<Pick<InboxChannelSummary, "id" | "attention">>;
}

export interface AttentionItem {
  readonly environmentId: EnvironmentId;
  readonly channelId: string;
  readonly conversation: InboxConversation;
}

export function attentionItems(
  inboxes: ReadonlyArray<AttentionInbox>,
): ReadonlyArray<AttentionItem> {
  const ranked: Array<{ readonly item: AttentionItem; readonly rank: number }> = [];
  for (const inbox of inboxes) {
    for (const channel of inbox.channels) {
      if (channel.attention === null) continue;
      for (const conversation of channel.attention.conversations) {
        if (!needsYou(conversation)) continue;
        ranked.push({
          item: {
            environmentId: inbox.environmentId,
            channelId: channel.id,
            conversation,
          },
          rank: conversation.kind === "dm" && conversation.unread ? 0 : 1,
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
