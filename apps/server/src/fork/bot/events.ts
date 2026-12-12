/**
 * Turns domain events into bot events: the end of a run in a work thread ends that bot's turn,
 * its items and those of threads it follows `now` give the chat a live status line, and what happens in a thread a bot started is
 * queued for it. Every other event costs one map lookup.
 */
import {
  isOrchestrationV2WorkActive,
  ThreadId,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2ThreadShell,
} from "@t3tools/contracts";
import {
  backgroundWorkHoldsCompletion,
  monitorHoldsWakeCompletion,
  turnItemUpdateCanEndBackgroundWork,
} from "@t3tools/shared/orchestrationV2PendingBackgroundWork";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";

import * as ThreadManagement from "../../orchestration-v2/ThreadManagementService.ts";
import { BotRuntime } from "./BotRuntime.ts";
import { activityLine, type ActivityLine, isTerminalRunStatus, nowIso } from "./operations.ts";
import type { OwnedThread } from "./store.ts";
import * as Bots from "./operations.ts";

/** What a bot's thread did: a run moved, or it asks for an answer or approval. */
export type ThreadChange =
  | { readonly type: "run"; readonly runId: string; readonly status: string }
  | { readonly type: "request"; readonly requestId: string; readonly kind: string };

const REPLY_CHARS = 800;
const REPORT_CHARS = 2_000;

const stoppedEvent = (
  thread: OwnedThread,
  title: string | undefined,
  status: string,
  reply: string | null,
) => {
  const head = `${describe(thread, title)} ${status.replace("_", " ")}.`;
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

/** `lastRunKey` suffix of a run that completed while work it awaits runs on: shown as running. */
const HELD = ":held";

const holdsCompletion = (shell: OrchestrationV2ThreadShell) =>
  backgroundWorkHoldsCompletion(shell.pendingBackgroundTasks ?? []) ||
  monitorHoldsWakeCompletion(shell);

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

/**
 * Records what a bot's thread did and tells the bot when its follow-up says to. The store keeps
 * what was reported, so a run updated many times after it ends, or seen again by reconcile after
 * a restart, is reported once.
 */
const observeThread = Effect.fn("ForkBot.observeThread")(function* (
  owned: OwnedThread,
  change: ThreadChange,
  knownShell?: OrchestrationV2ThreadShell,
) {
  const runtime = yield* BotRuntime;
  const bots = yield* Bots.BotOperations;
  const store = yield* runtime.store;
  const botId = owned.botId;
  const touch = Effect.gen(function* () {
    if (owned.itemId !== null) yield* store.updateItem(botId, owned.itemId, {}, yield* nowIso);
  });

  if (change.type === "request") {
    if (owned.takenOver || owned.lastRequestId === change.requestId) return;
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

  // A run the bot did not send is the user typing in its thread: it is theirs now. Checked on a
  // terminal status too, since a run that ended while the server was down arrives only as that.
  const seenRun = owned.lastRunKey?.startsWith(`${change.runId}:`) === true;
  const takenNow =
    !owned.takenOver &&
    !seenRun &&
    (yield* bots.takenOverByUser(owned.projectId, owned.threadId, owned.handedBackAt));
  if (takenNow) {
    yield* store.clearThreadRoutineAttribution(owned.threadId);
    yield* store.updateThread(owned.threadId, { takenOver: true }, yield* nowIso);
    yield* bots.notify(
      botId,
      `The user took over ${describe(owned).toLowerCase()}. Leave it to them until they hand it back.`,
      false,
      owned.follow === "now" ? undefined : "profile",
    );
  }
  const takenOver = owned.takenOver || takenNow;

  if (!isTerminalRunStatus(change.status)) {
    if (owned.routineId !== null && !takenOver && change.status !== "queued") {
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
    runtime.publish(botId, owned.follow === "now" && !takenOver ? undefined : "profile");
    return;
  }

  const key = `${change.runId}:${change.status}`;
  if (owned.lastRunKey === key) {
    if (owned.status !== change.status) {
      yield* store.updateThread(owned.threadId, { status: change.status }, yield* nowIso);
      runtime.publish(botId, owned.follow === "now" && !takenOver ? undefined : "profile");
    }
    return;
  }
  const shell =
    knownShell ??
    (change.status === "completed" || !takenOver ? yield* readShell(owned.threadId) : null);
  // It stays running until that work ends; the next run, or `releaseHeld`, reports the end.
  if (
    change.status === "completed" &&
    shell !== null &&
    shell.latestRunId === change.runId &&
    holdsCompletion(shell)
  ) {
    const held = `${change.runId}${HELD}`;
    if (owned.lastRunKey === held) return;
    if (owned.routineId !== null && !takenOver) {
      yield* store.resolveThreadRunRoutine(owned.threadId, change.runId, true, true);
    }
    yield* store.updateThread(
      owned.threadId,
      { status: "running", lastRunKey: held },
      yield* nowIso,
    );
    runtime.publish(botId, owned.follow === "now" ? undefined : "profile");
    return;
  }
  if (takenOver) {
    yield* store.updateThread(
      owned.threadId,
      { status: change.status, lastRunKey: key },
      yield* nowIso,
    );
    runtime.publish(botId, "profile");
    return;
  }
  const reply = yield* bots
    .replyOf(owned.projectId, owned.threadId, change.runId, true)
    .pipe(Effect.orElseSucceed(() => null));
  if (reply !== null && reply.trim() !== "") {
    yield* store.addMemoryInput(botId, "worker", reply, `${owned.threadId}:${change.runId}`);
  }
  yield* store.updateThread(owned.threadId, { lastRunKey: key }, yield* nowIso);
  yield* touch;
  const failed = change.status !== "completed";
  const wakes = owned.follow === "now" || (owned.follow === "attention" && failed);
  const routineMessageId =
    owned.routineId === null
      ? null
      : yield* store.resolveThreadRunRoutine(owned.threadId, change.runId, true);
  const routine =
    wakes && owned.routineId !== null && routineMessageId !== null
      ? { messageId: routineMessageId, routineId: owned.routineId }
      : undefined;
  // The status is recorded once the bot woke, so a bot taking up the answer stays working.
  yield* bots
    .notify(
      botId,
      stoppedEvent(owned, shell?.title, change.status, reply?.trim() ?? null),
      wakes,
      "profile",
      routine,
    )
    .pipe(
      Effect.ensuring(
        Effect.gen(function* () {
          yield* store.updateThread(owned.threadId, { status: change.status }, yield* nowIso);
          runtime.publish(botId, owned.follow === "now" ? undefined : "profile");
        }).pipe(Effect.orDie),
      ),
    );
});

/** Background work holding a finished turn ended without a new run, as when the user stops it. */
const releaseHeld = Effect.fn("ForkBot.releaseHeld")(function* (owned: OwnedThread) {
  if (owned.lastRunKey?.endsWith(HELD) !== true) return;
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
      if (event.type === "run.updated" && isTerminalRunStatus(event.payload.status)) {
        yield* bots.finishRun(workBot, event.payload.id, event.payload.status);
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
    if (!runtime.ownedThreads.has(event.threadId)) return;
    // Most items are streamed text or a tool's repeated updates: skip the read for those.
    const shown = runtime.activity.get(runtime.ownedThreads.get(event.threadId) ?? "")?.key;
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
    if (event.type === "turn-item.updated") {
      if (line === null || line.key === shown) return;
      if (owned.follow === "now" && !owned.takenOver)
        yield* showActivity(owned.botId, owned.threadId, line);
      return;
    }
    if (event.type === "run.updated") {
      yield* observeThread(owned, {
        type: "run",
        runId: event.payload.id,
        status: event.payload.status,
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
    // A held thread is closed out even when the user took it over, or it would stay running.
    if (listed.takenOver && listed.lastRunKey?.endsWith(HELD) !== true) continue;
    const shell = yield* threads
      .getThreadShell(ThreadId.make(listed.threadId))
      .pipe(Effect.orElseSucceed(() => null));
    if (shell === null) continue;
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
