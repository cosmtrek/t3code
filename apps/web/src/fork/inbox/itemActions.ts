import type { EnvironmentId } from "@t3tools/contracts";

import { toastManager } from "../../components/ui/toast";
import { forkRequest } from "../forkApiAccess";
import type { InboxConversation, InboxDelegation } from "../types";

export const delegationPath = (channelId: string, delegationId: string) =>
  `/inbox/delegation?${new URLSearchParams({ channelId, delegationId }).toString()}`;

function fail(title: string, error: unknown) {
  toastManager.add({
    type: "error",
    title,
    description: error instanceof Error ? error.message : String(error),
  });
}

/** False when the server refused; the user has been told. */
export async function setConversationRead(
  environmentId: EnvironmentId,
  conversation: InboxConversation,
  read: boolean,
): Promise<boolean> {
  try {
    await forkRequest(environmentId, "/inbox/read", {
      method: "POST",
      body: {
        channelId: conversation.channelId,
        conversationId: conversation.id,
        read,
        // What the user saw, not what has arrived since.
        ...(conversation.lastMessage ? { lastMessageAt: conversation.lastMessage.createdAt } : {}),
      },
    });
    return true;
  } catch (error) {
    fail("Could not update the conversation", error);
    return false;
  }
}

/** Marks the delegation's finished run as seen; false when there was none or the server refused. */
export async function markDelegationSeen(
  environmentId: EnvironmentId,
  delegation: InboxDelegation,
): Promise<boolean> {
  const runCompletedAt = delegation.thread?.runCompletedAt;
  if (!runCompletedAt) return false;
  try {
    await forkRequest(environmentId, "/inbox/seen", {
      method: "POST",
      body: { channelId: delegation.channelId, delegationId: delegation.id, runCompletedAt },
    });
    return true;
  } catch (error) {
    fail("Could not update the delegation", error);
    return false;
  }
}

/** Marks the follow-up done, which settles its thread too, or open again; false when refused. */
export async function settleDelegation(
  environmentId: EnvironmentId,
  delegation: Pick<InboxDelegation, "id" | "channelId">,
  settled: boolean,
): Promise<boolean> {
  try {
    await forkRequest(environmentId, "/inbox/settle", {
      method: "POST",
      body: { channelId: delegation.channelId, delegationId: delegation.id, settled },
    });
    return true;
  } catch (error) {
    fail(settled ? "Could not settle the follow-up" : "Could not reopen the follow-up", error);
    return false;
  }
}

/** The chat app's own id, for agents and tools that message the conversation directly. */
export async function copyConversationId(conversation: InboxConversation) {
  try {
    await navigator.clipboard.writeText(conversation.id);
    toastManager.add({
      type: "success",
      title: "Copied the chat ID",
      description: conversation.id,
    });
  } catch (error) {
    fail("Could not copy the chat ID", error);
  }
}
