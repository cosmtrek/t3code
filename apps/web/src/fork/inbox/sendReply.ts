import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";

import { toastManager } from "../../components/ui/toast";
import { ForkApiError } from "@t3tools/fork-client/http";
import { forkRequest } from "../forkApiAccess";
import type { ConversationResponse, InboxConversation, Mention, SendResult } from "../types";
import { mentionablePeople, mentionsIn } from "@t3tools/fork-client/inbox-draft";

type ConversationRef = Pick<InboxConversation, "channelId" | "id">;

/** People who wrote in the conversation's newest page; null when it could not be read. */
export async function readMentionable(
  environmentId: EnvironmentId,
  conversation: ConversationRef,
): Promise<ReadonlyArray<Mention> | null> {
  const page = await forkRequest<ConversationResponse>(
    environmentId,
    `/inbox/conversation?${new URLSearchParams({
      channelId: conversation.channelId,
      conversationId: conversation.id,
    }).toString()}`,
  ).catch(() => null);
  return page === null ? null : mentionablePeople(page.messages);
}

export interface ReplyToSend {
  readonly conversation: ConversationRef;
  readonly text: string;
  readonly replyTo: { readonly messageId: string; readonly inThread: boolean | null } | null;
  readonly markdown: boolean;
  /** Whom `@name` in the text may mention. */
  readonly people: ReadonlyArray<Mention>;
  readonly attachments: ReadonlyArray<{ readonly uploadId: string | null; readonly name: string }>;
}

/** Sends the reply and reports any failures after the channel confirms delivery. */
export async function sendReply(
  environmentId: EnvironmentId,
  reply: ReplyToSend,
): Promise<SendResult | { readonly failure: string; readonly deliveryUnknown?: boolean }> {
  const mentioned = reply.text.includes("@") ? mentionsIn(reply.text, reply.people) : [];
  const result = await forkRequest<SendResult>(environmentId, "/inbox/send", {
    method: "POST",
    body: {
      channelId: reply.conversation.channelId,
      conversationId: reply.conversation.id,
      ...(reply.replyTo ? { replyToId: reply.replyTo.messageId } : {}),
      ...(reply.replyTo?.inThread != null ? { inThread: reply.replyTo.inThread } : {}),
      text: reply.text,
      ...(mentioned.length > 0 ? { mentions: mentioned } : {}),
      ...(reply.markdown ? { format: "markdown" } : {}),
      ...(reply.attachments.length > 0
        ? {
            attachments: reply.attachments.map(({ uploadId, name }) => ({ uploadId, name })),
          }
        : {}),
    },
  }).catch((cause: unknown) => {
    const deliveryUnknown = cause instanceof ForkApiError && cause.code === "delivery_unknown";
    return {
      failure: deliveryUnknown
        ? "Delivery unknown: the adapter did not confirm the message. Check the chat before sending again."
        : cause instanceof Error
          ? cause.message
          : String(cause),
      deliveryUnknown,
    };
  });
  if ("failure" in result) return result;
  if (result.failedAttachments.length > 0) {
    toastManager.add({
      type: "warning",
      title: `Sent, but these files did not go out: ${result.failedAttachments.join(", ")}.`,
    });
  }
  if (result.unresolvedMentions.length > 0) {
    toastManager.add({
      type: "warning",
      title: `Sent, but not everyone was notified: ${result.unresolvedMentions.join(", ")}.`,
    });
  }
  return result;
}
