import { workerRenderHints } from "./render.ts";
/**
 * Turns domain events into bot events: the end of a run in a work thread ends that bot's turn,
 * its items and those of threads it follows `now` give the chat a live status line, and what happens in a thread a bot started is
 * queued for it. Every other event costs one map lookup.
 */
import { ThreadId, ProjectId, RunId } from "@t3tools/contracts/baseSchemas";
import {
  isOrchestrationV2WorkActive,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2ConversationMessage,
  type OrchestrationV2ThreadShell,
} from "@t3tools/contracts/orchestrationV2";
import { turnItemUpdateCanEndBackgroundWork } from "@t3tools/shared/orchestrationV2PendingBackgroundWork";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";

import * as ThreadManagement from "../../orchestration-v2/ThreadManagementService.ts";
import { BotRuntime } from "./BotRuntime.ts";
import { activityLine, type ActivityLine, isTerminalRunStatus, nowIso } from "./operations.ts";
import { HELD_RUN_SUFFIX, type OwnedThread } from "./store.ts";
import { holdsCompletion, isConsumedSteer, isDirectUserMessage, isSteerItem } from "./userTurn.ts";
import * as Bots from "./operations.ts";

/** What a bot's thread did: a run moved, or it asks for an answer or approval. */
export type ThreadChange =
  | {
      readonly type: "run";
      readonly runId: string;
      readonly status: string;
      readonly messageId?: string;
      readonly continuesRunId?: string;
    }
  | { readonly type: "request"; readonly requestId: string; readonly kind: string };

const REPLY_CHARS = 800;
const REPORT_CHARS = 2_000;

const stoppedEvent = (
  thread: OwnedThread,
  title: string | undefined,
  status: string,
  reply: string | null,
  userInput: string | undefined,
) => {
  const userContext =
    userInput === undefined
      ? ""
      : ` The user added a message directly in this thread:\n${userInput.replace(/^/gm, "  > ")}\n`;
  const head = `${describe(thread, title)} ${status.replace("_", " ")}.${userContext}`;
  const read = `\`thread read ${thread.threadId}\``;
  const missing = `The worker left no report; read it with ${read}.`;
  if (reply === null)
    return `${head} It left no message; read it with ${read}. The worker left no report.`;

  const report = Array.from(reply.matchAll(/^## Report[ \t]*\r?$/gm)).at(-1);
  if (report !== undefined) {
    const section = reply.slice(report.index);
    const body = section.slice(0, REPORT_CHARS).replace(/[\uD800-\uDBFF]$/u, "");
    const tail = section.length > REPORT_CHARS ? `… (cut)\n  ${read} has the rest.` : "";
    return `${head} Its report:\n${body.replace(/^/gm, "  > ")}${tail}`;
  }

  const quoted = reply.slice(0, REPLY_CHARS).replace(/^/gm, "  > ");
  if (quoted.length <= REPLY_CHARS) return `${head} Its last message:\n${quoted}\n  ${missing}`;
  const body = quoted.slice(0, REPLY_CHARS).replace(/[\uD800-\uDBFF]$/u, "");
  return `${head} Its last message:\n${body}… (cut)\n  ${read} has the rest. The worker left no report.`;
};

const readShell = Effect.fnUntraced(function* (threadId: string) {
  const threads = yield* ThreadManagement.ThreadManagementService;
  return yield* threads
    .getThreadShell(ThreadId.make(threadId))
    .pipe(Effect.orElseSucceed(() => null));
});

/** Events after which work holding a finished turn may have ended. */
const mayEndBackgroundWork = (event: OrchestrationV2DomainEvent) => {
  switch (event.type) {
    case "run.background-work-cancelled":
    case "provider-thread.updated":
      return true;
    case "subagent.updated":
      return !isOrchestrationV2WorkActive(event.payload.status);
    case "turn-item.updated":
      return turnItemUpdateCanEndBackgroundWork(event.payload);
    default:
      return false;
  }
};

const describe = (thread: OwnedThread, title?: string) =>
  `Thread ${thread.threadId}${title ? ` ${JSON.stringify(title)}` : ""}${thread.itemId === null ? "" : ` (item #${thread.itemId})`}`;

const runUserMessages = Effect.fn("ForkBot.runUserMessages")(function* (
  owned: OwnedThread,
  runId: string,
) {
  const threads = yield* ThreadManagement.ThreadManagementService;
  const { messages } = yield* threads
    .getProjectThreadRecords(
      { projectId: ProjectId.make(owned.projectId), threadId: ThreadId.make(owned.threadId) },
      ["messages"],
      { messageRoles: ["user"], messageRunIds: [RunId.make(runId)] },
    )
    .pipe(Effect.orElseSucceed(() => ({ messages: [] })));
  return messages.toSorted(
    (left, right) =>
      DateTime.toEpochMillis(left.createdAt) - DateTime.toEpochMillis(right.createdAt),
  );
});

function summarizeUserInput(latest: OrchestrationV2ConversationMessage): string {
  const text =
    latest.text.trim() ||
    latest.attachments
      .map((attachment) => (attachment.type === "image" ? "[Image]" : `[File] ${attachment.name}`))
      .join(" ") ||
    "[No text]";
  return text.length > REPLY_CHARS
    ? `${text.slice(0, REPLY_CHARS).replace(/[\uD800-\uDBFF]$/u, "")}… (cut)`
    : text;
}

/**
 * Records what a bot's thread did and tells the bot when its follow-up says to. The store keeps
 * what was reported, so a run updated many times after it ends, or seen again by reconcile after
 * a restart, is reported once.
 */
const observeThread = Effect.fn("ForkBot.observeThread")(function* (
  registered: OwnedThread,
  change: ThreadChange,
  knownShell?: OrchestrationV2ThreadShell,
) {
  const runtime = yield* BotRuntime;
  const bots = yield* Bots.BotOperations;
  const store = yield* runtime.store;
  const shell =
    knownShell ??
    (change.type === "run" && isTerminalRunStatus(change.status)
      ? yield* readShell(registered.threadId)
      : null);
  const owned = { ...registered, projectId: shell?.projectId ?? registered.projectId };
  const botId = owned.botId;
  const workerScope = owned.follow === "now" || owned.routineId !== null ? undefined : "profile";
  const touch = Effect.gen(function* () {
    if (owned.itemId !== null) yield* store.updateItem(botId, owned.itemId, {}, yield* nowIso);
  });

  if (change.type === "request") {
    if (owned.lastRequestId === change.requestId) return;
    yield* store.updateThread(owned.threadId, { lastRequestId: change.requestId }, yield* nowIso);
    yield* touch;
    const what = change.kind === "user_input" ? "a question answered" : "an approval";
    const routine =
      owned.routineId !== null && owned.routineMessageId !== null
        ? { messageId: owned.routineMessageId, routineId: owned.routineId }
        : undefined;
    // Blocked until someone answers, so it always wakes the bot.
    yield* bots.notify(
      botId,
      `${describe(owned)} waits for ${what}. Only the user can answer it in the thread: tell them.`,
      true,
      "profile",
      routine,
    );
    return;
  }

  const seenRun = owned.lastRunKey?.startsWith(`${change.runId}:`) === true;
  const key = `${change.runId}:${change.status}`;
  const terminal = isTerminalRunStatus(change.status);
  if (terminal && (yield* store.workerRunWasReported(owned.threadId, change.runId))) return;
  const runMessages =
    (terminal && owned.lastRunKey !== key) || (!seenRun && owned.itemId !== null)
      ? yield* runUserMessages(owned, change.runId)
      : [];
  const messages = runMessages.filter(isDirectUserMessage);
  if (owned.itemId !== null) {
    for (const message of messages) {
      if (yield* store.observeUserMessage(owned, message.id, yield* nowIso)) runtime.publish(botId);
    }
  }

  if (!terminal) {
    if (owned.routineId !== null && change.status !== "queued") {
      yield* store.resolveThreadRunRoutine(owned.threadId, change.runId, false);
    }
    if (owned.status === change.status && seenRun) return;
    if (change.status === "queued" && !isTerminalRunStatus(owned.status) && !seenRun) return;
    yield* store.updateThread(
      owned.threadId,
      {
        status: change.status,
        lastRunKey: `${change.runId}:${change.status}`,
      },
      yield* nowIso,
    );
    runtime.publish(botId, workerScope);
    return;
  }

  if (owned.lastRunKey === key) {
    if (owned.status !== change.status) {
      yield* store.updateThread(owned.threadId, { status: change.status }, yield* nowIso);
      runtime.publish(botId, workerScope);
    }
    return;
  }
  if (
    owned.heldSourceRunId === change.runId &&
    shell?.latestRunId != null &&
    shell.latestRunId !== change.runId
  )
    return;
  const runRecord =
    (owned.routineId === null && owned.heldSourceRunId === null) || change.messageId !== undefined
      ? undefined
      : (yield* (yield* ThreadManagement.ThreadManagementService)
          .getProjectThreadRecords(
            { projectId: ProjectId.make(owned.projectId), threadId: ThreadId.make(owned.threadId) },
            ["runs"],
            { runIds: [RunId.make(change.runId)] },
          )
          .pipe(Effect.orElseSucceed(() => ({ runs: [] })))).runs.find(
          ({ id }) => id === change.runId,
        );
  const rootMessageId = change.messageId ?? runRecord?.userMessageId;
  const rootMessage = runMessages.find(({ id }) => id === rootMessageId);
  const continuesRunId =
    change.continuesRunId ??
    runRecord?.restartContinuationOfRunId ??
    runRecord?.usageLimitContinuationOfRunId ??
    runRecord?.manualContinuationOfRunId ??
    rootMessage?.delegatedCompletion?.parentRunId ??
    rootMessage?.notification?.sourceRunId;
  const explicitFiring =
    owned.routineId === null || rootMessageId === undefined
      ? null
      : yield* store.routineWorkerFiring(owned.threadId, rootMessageId);
  const continuesHeld =
    owned.heldSourceRunId !== null &&
    (owned.heldSourceRunId === change.runId ||
      owned.heldSourceRunId === continuesRunId ||
      (change.status === "completed" &&
        shell?.latestRunId === change.runId &&
        shell.latestRunBackgroundWake === true &&
        !holdsCompletion(shell)));
  const preservesHeld = owned.heldSourceRunId !== null && !continuesHeld;
  const heldUserInput = continuesHeld ? owned.heldUserInput : null;
  const latestUserMessage = messages.at(-1);
  const currentInput =
    latestUserMessage === undefined ? null : summarizeUserInput(latestUserMessage);
  const userInput =
    [heldUserInput, currentInput === heldUserInput ? null : currentInput]
      .filter((text) => text !== null)
      .join("\n\n") || undefined;

  const firing = explicitFiring ?? (continuesHeld ? owned.heldRoutineFiring : null);
  // It stays running until that work ends; the next run, or `releaseHeld`, reports the end.
  if (
    !preservesHeld &&
    change.status === "completed" &&
    shell !== null &&
    shell.latestRunId === change.runId &&
    holdsCompletion(shell)
  ) {
    const held = `${change.runId}${HELD_RUN_SUFFIX}`;
    if (owned.lastRunKey === held) return;
    if (owned.routineId !== null) {
      yield* store.resolveThreadRunRoutine(owned.threadId, change.runId, true, true);
    }
    if (
      yield* store.holdWorkerRun(
        owned.threadId,
        change.runId,
        rootMessageId,
        userInput ?? null,
        firing,
        yield* nowIso,
      )
    ) {
      runtime.publish(botId, workerScope);
    }
    return;
  }
  const reply = yield* bots
    .replyOf(owned.projectId, owned.threadId, change.runId, true)
    .pipe(Effect.orElseSucceed(() => null));
  const releasedHeldRunId = continuesHeld ? owned.heldSourceRunId : null;
  const attribution =
    firing === null
      ? undefined
      : {
          botId,
          firing,
          worker: {
            threadId: owned.threadId,
            runId: change.runId,
            title: shell?.title ?? null,
            status: change.status,
            updatedAt: yield* nowIso,
          },
        };
  if (
    !(yield* store.markWorkerRunReported(
      owned.threadId,
      change.runId,
      releasedHeldRunId,
      attribution,
    ))
  )
    return;
  if (reply !== null && reply.trim() !== "") {
    yield* store.addMemoryInput(botId, "worker", reply, `${owned.threadId}:${change.runId}`);
  }
  if (owned.routineId !== null)
    yield* store.recordRoutineWorkerResult(
      owned,
      change.runId,
      rootMessageId,
      firing,
      change.status,
    );
  if (!preservesHeld) yield* store.updateThread(owned.threadId, { lastRunKey: key }, yield* nowIso);
  yield* touch;
  const failed = change.status !== "completed";
  const wakes = owned.follow === "now" || (owned.follow === "attention" && failed);
  const routineMessageId =
    owned.routineId === null
      ? null
      : yield* store.resolveThreadRunRoutine(owned.threadId, change.runId, true);
  const routine =
    wakes &&
    (!preservesHeld || explicitFiring !== null) &&
    userInput === undefined &&
    owned.routineId !== null &&
    routineMessageId !== null
      ? { messageId: routineMessageId, routineId: owned.routineId }
      : undefined;
  const text = stoppedEvent(owned, shell?.title, change.status, reply?.trim() ?? null, userInput);
  const renderRuns = [
    ...(releasedHeldRunId === null ? [] : [releasedHeldRunId]),
    ...(failed ? [] : [change.runId]),
  ];
  const hints =
    !wakes || userInput !== undefined || renderRuns.length === 0
      ? []
      : yield* workerRenderHints(
          Bots.toolCommand(runtime, botId),
          owned.projectId,
          owned.threadId,
          renderRuns,
        );
  // The status is recorded once the bot woke, so a bot taking up the answer stays working.
  yield* bots
    .notify(
      botId,
      [text, ...hints].join("\n"),
      wakes,
      "profile",
      routine,
      owned.follow === "routine" ? owned.routineId : undefined,
    )
    .pipe(
      Effect.ensuring(
        Effect.gen(function* () {
          if (!preservesHeld)
            yield* store.updateThread(owned.threadId, { status: change.status }, yield* nowIso);
          runtime.publish(botId, workerScope);
        }).pipe(Effect.orDie),
      ),
    );
});

/** Background work holding a finished turn ended without a new run, as when the user stops it. */
const releaseHeld = Effect.fn("ForkBot.releaseHeld")(function* (owned: OwnedThread) {
  if (owned.heldSourceRunId === null && owned.lastRunKey?.endsWith(HELD_RUN_SUFFIX) !== true)
    return;
  const shell = yield* readShell(owned.threadId);
  if (shell === null || shell.latestRunId === null || !isTerminalRunStatus(shell.status)) return;
  yield* observeThread(
    owned,
    { type: "run", runId: shell.latestRunId, status: shell.status },
    shell,
  );
});

export const followThreads = Effect.fn("ForkBot.followThreads")(function* <E, R>(
  events: Stream.Stream<OrchestrationV2DomainEvent, E, R>,
) {
  const runtime = yield* BotRuntime;
  const bots = yield* Bots.BotOperations;
  // Work-thread requests already posted; a request is updated more than once while pending.
  const posted = new Set<string>();
  const showActivity = Effect.fn("ForkBot.showActivity")(function* (
    botId: string,
    threadId: string,
    line: ActivityLine | null,
  ) {
    if (line === null) return;
    const since = (yield* runtime.existingStore()?.workingSince(botId) ?? Effect.undefined) ?? null;
    const latest = runtime.activity.get(botId);
    if (since === null || (latest?.key === line.key && latest.since === since)) return;
    runtime.publishActivity(botId, { threadId, ...line, since });
  });
  // Untraced: it runs for every domain event in the environment.
  const handle = Effect.fnUntraced(function* (event: OrchestrationV2DomainEvent) {
    if (runtime.memoryThreads.has(event.threadId)) return;
    const workBot = runtime.workThreads.get(event.threadId);
    if (workBot !== undefined) {
      if (event.type === "turn-item.updated") {
        const shown = runtime.activity.get(workBot)?.key;
        yield* showActivity(workBot, event.threadId, activityLine(event.payload, shown));
      }
      if (
        ((event.type === "run.created" || event.type === "run.updated") &&
          (isTerminalRunStatus(event.payload.status) ||
            event.payload.restartContinuationOfRunId !== undefined)) ||
        (event.type === "turn-item.updated" && event.payload.type === "run_interrupt_request")
      ) {
        yield* bots.reconcileActiveTurn(workBot, event.threadId);
      }
      // The turn cannot go on until someone answers in the work thread, and only the user can.
      if (
        event.type === "runtime-request.updated" &&
        event.payload.status === "pending" &&
        !posted.has(event.payload.id)
      ) {
        posted.add(event.payload.id);
        yield* bots.postError(
          workBot,
          `The bot's turn waits for ${event.payload.kind === "user_input" ? "an answer" : "an approval"} in its work thread. Open the work thread to answer it.`,
        );
      }
      return;
    }
    const botId = runtime.ownedThreads.get(event.threadId);
    if (botId === undefined) return;
    switch (event.type) {
      case "thread.archived":
      case "thread.unarchived":
      case "thread.settled":
      case "thread.unsettled":
      case "thread.deleted":
      case "thread.guest-share-updated":
        runtime.publish(botId);
        return;
    }
    if (event.type === "thread.metadata-updated") {
      const store = yield* runtime.store;
      const owned = yield* store.getThread(event.threadId);
      if (owned !== null && owned.projectId !== event.payload.projectId) {
        yield* store.updateThread(
          event.threadId,
          { projectId: event.payload.projectId },
          yield* nowIso,
        );
        runtime.publish(botId);
      }
      return;
    }
    if (
      event.type === "turn-item.updated" &&
      isSteerItem(event.payload) &&
      event.payload.createdBy === "system" &&
      isConsumedSteer(event.payload)
    ) {
      yield* (yield* runtime.store).recordRoutineWorkerMessage(
        event.threadId,
        event.payload.messageId,
        null,
      );
    }
    // Most items are streamed text or a tool's repeated updates: skip the read for those.
    const shown = runtime.activity.get(botId)?.key;
    const line = event.type === "turn-item.updated" ? activityLine(event.payload, shown) : null;
    const mayRelease = mayEndBackgroundWork(event);
    if (
      event.type === "turn-item.updated" &&
      (line === null || line.key === shown) &&
      !mayRelease
    ) {
      return;
    }
    const owned = yield* (yield* runtime.store).getThread(event.threadId);
    if (owned === null) return;
    if (mayRelease) yield* releaseHeld(owned);
    if (
      event.type === "message.updated" &&
      isDirectUserMessage(event.payload) &&
      event.payload.runId !== null
    ) {
      const reopened = yield* (yield* runtime.store).observeUserMessage(
        owned,
        event.payload.id,
        yield* nowIso,
      );
      if (reopened) runtime.publish(botId);
      return;
    }
    if (event.type === "turn-item.updated") {
      if (line === null || line.key === shown) return;
      if (owned.follow === "now") yield* showActivity(owned.botId, owned.threadId, line);
      return;
    }
    if (event.type === "run.updated") {
      const continuesRunId =
        event.payload.restartContinuationOfRunId ??
        event.payload.usageLimitContinuationOfRunId ??
        event.payload.manualContinuationOfRunId;
      yield* observeThread(owned, {
        type: "run",
        runId: event.payload.id,
        status: event.payload.status,
        ...(event.payload.userMessageId === undefined
          ? {}
          : { messageId: event.payload.userMessageId }),
        ...(continuesRunId === undefined ? {} : { continuesRunId }),
      });
    }
    if (event.type === "runtime-request.updated" && event.payload.status === "pending") {
      yield* observeThread(owned, {
        type: "request",
        requestId: event.payload.id,
        kind: event.payload.kind,
      });
    }
  });
  yield* events.pipe(
    Stream.runForEach((event) =>
      handle(event).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("A bot could not take a thread event.", { cause }),
        ),
      ),
    ),
  );
});

/**
 * On startup: events do not replay, so read each of the bots' threads and report what changed
 * while the server was down, as the event would have.
 */
export const reconcileThreads = Effect.fn("ForkBot.reconcileThreads")(function* () {
  const runtime = yield* BotRuntime;
  const threads = yield* ThreadManagement.ThreadManagementService;
  const store = runtime.existingStore();
  if (store === null) return;
  for (const listed of yield* store.listThreads()) {
    const shell = yield* threads
      .getThreadShell(ThreadId.make(listed.threadId))
      .pipe(Effect.orElseSucceed(() => null));
    if (shell === null) continue;
    if (shell.projectId !== undefined && shell.projectId !== listed.projectId) {
      yield* store.updateThread(listed.threadId, { projectId: shell.projectId }, yield* nowIso);
      runtime.publish(listed.botId);
    }
    if (shell.latestRunId !== null && shell.status !== "idle") {
      yield* observeThread(
        (yield* store.getThread(listed.threadId)) ?? listed,
        { type: "run", runId: shell.latestRunId, status: shell.status },
        shell,
      );
    }
    if (shell.pendingRuntimeRequest !== null) {
      yield* observeThread((yield* store.getThread(listed.threadId)) ?? listed, {
        type: "request",
        requestId: shell.pendingRuntimeRequest.id,
        kind: shell.pendingRuntimeRequest.kind,
      });
    }
  }
});
