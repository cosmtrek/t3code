import type {
  OrchestrationV2ConversationMessage,
  OrchestrationV2RunStatus,
  OrchestrationV2ThreadProjection,
  OrchestrationV2ThreadShell,
  OrchestrationV2TurnItem,
} from "@t3tools/contracts/orchestrationV2";

import {
  backgroundWorkHoldsCompletion,
  monitorHoldsWakeCompletion,
} from "@t3tools/shared/orchestrationV2PendingBackgroundWork";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import type { ProjectionRecordFilter } from "../../orchestration-v2/ProjectionStore.ts";

export const BOT_USER_TURN_BUSY =
  "The user has an active or queued turn in this thread. Wait for it to finish, then use `thread read` before deciding what to do next.";

export const holdsCompletion = (shell: OrchestrationV2ThreadShell) =>
  backgroundWorkHoldsCompletion(shell.pendingBackgroundTasks ?? []) ||
  monitorHoldsWakeCompletion(shell);

const USER_TURN_PENDING_STATUSES: ReadonlyArray<OrchestrationV2RunStatus> = [
  "preparing",
  "queued",
  "starting",
  "running",
  "waiting",
];

export const isDirectUserMessage = (message: OrchestrationV2ConversationMessage) =>
  message.createdBy === "user" &&
  message.role === "user" &&
  message.notification === undefined &&
  message.delegatedCompletion === undefined &&
  message.idleCompaction === undefined;

type UserMessageItem = Extract<OrchestrationV2TurnItem, { readonly type: "user_message" }>;

export function isSteerItem(item: OrchestrationV2TurnItem): item is UserMessageItem {
  return (
    item.type === "user_message" &&
    (item.inputIntent === "steer" || item.inputIntent === "promoted_queued_to_steer")
  );
}

export function isConsumedSteer(item: UserMessageItem): boolean {
  return (
    item.status === "completed" &&
    item.startedAt !== null &&
    item.completedAt !== null &&
    DateTime.toEpochMillis(item.completedAt) > DateTime.toEpochMillis(item.startedAt)
  );
}

type UserTurnRecords = Pick<OrchestrationV2ThreadProjection, "runs" | "messages" | "turnItems">;

export const hasPendingDirectUserTurn = Effect.fn("ForkBot.hasPendingDirectUserTurn")(function* <
  E,
  R,
>(
  read: (
    fields: ReadonlyArray<keyof UserTurnRecords>,
    filter: ProjectionRecordFilter,
  ) => Effect.Effect<UserTurnRecords, E, R>,
) {
  const { runs, turnItems } = yield* read(["runs", "turnItems"], {
    runStatuses: USER_TURN_PENDING_STATUSES,
    turnItemTypes: ["user_message"],
    turnItemStatuses: ["pending"],
  });
  const active = new Set(
    runs.filter((run) => USER_TURN_PENDING_STATUSES.includes(run.status)).map((run) => run.id),
  );
  const unread = new Map(
    turnItems
      .filter(isSteerItem)
      .filter((item) => item.status === "pending" && item.runId !== null)
      .map((item) => [item.messageId, item.runId]),
  );
  const runIds = new Set(active);
  for (const runId of unread.values()) if (runId !== null) runIds.add(runId);
  if (runIds.size === 0) return false;
  const { messages } = yield* read(["messages"], {
    messageRoles: ["user"],
    messageRunIds: [...runIds],
  });
  return messages.some(
    (message) =>
      isDirectUserMessage(message) &&
      message.runId !== null &&
      (active.has(message.runId) || unread.get(message.id) === message.runId),
  );
});
