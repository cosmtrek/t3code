// @effect-diagnostics nodeBuiltinImport:off -- Paths and run identities use the host representation.
import * as NodeCrypto from "node:crypto";
import * as NodePath from "node:path";
import { CommandId, MessageId, ProjectId, RunId, ThreadId } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import { ThreadManagementService } from "../../orchestration-v2/ThreadManagementService.ts";
import * as Intake from "../../orchestration-v2/ThreadMessageIntake.ts";
import { ManagedProjectFolders } from "../../project/ManagedProjectFolders.ts";
import { BotRuntime } from "./BotRuntime.ts";
import { BotOperationError, type BotRejection } from "./errors.ts";
import {
  dropMemorySnapshot,
  emptyMemoryDigest,
  FORGOTTEN,
  memoryDigest,
  MEMORY_SECRET,
  readMemoryInstructions,
  removeUnsafeInstructions,
  restoreMemoryChange,
  restoreMemorySnapshot,
  takeMemorySnapshot,
  validateMemorySnapshot,
} from "./memorySnapshot.ts";
import { memoryModelFor, runtimeModeFor, localDay, localTime } from "./operations.ts";
import {
  TERMINAL_RUN_STATUSES,
  type Bot,
  type MemoryChange,
  type MemoryRun,
  type MemoryState,
} from "./store.ts";

const RUN_TIMEOUT = 20 * 60_000;
const INITIAL_BACKOFF = 30 * 60_000;
const MAX_BACKOFF = 6 * 60 * 60_000;
const TERMINAL = new Set<string>(TERMINAL_RUN_STATUSES);
const CONFIRMATION =
  /^(?:o+k(?:ay)?|k|yes|yep|sure|got it|sounds good|go ahead|please continue|continue|thanks?|thank you|好(?:的)?|行|嗯+|是的|可以|收到|继续|谢谢|没问题)[\s.!?。！？👍]*$/iu;

type Runtime = BotRuntime["Service"];

const io = <A>(stage: string, attempt: () => Promise<A>) =>
  Effect.tryPromise({
    try: attempt,
    catch: (cause) =>
      new BotOperationError({ stage: "memory", cause: new Error(stage, { cause }) }),
  });

export const memoryThreadTitle = (name: string) => `${name} memory`;

const memoryPaths = (runtime: Runtime, botId: string) => ({
  base: runtime.files.memory.memoryPath(runtime.botsDir, botId),
  snapshot: NodePath.join(runtime.botsDir, botId, "memory-snapshot"),
});

const target = (run: MemoryRun) => ({
  projectId: ProjectId.make(run.projectId),
  threadId: ThreadId.make(run.threadId),
});

type Batch = Effect.Success<ReturnType<import("./store.ts").BotStore["Service"]["memoryBatch"]>>;

function prompt(run: MemoryRun, batch: Batch, forgotten: string) {
  return [
    "Update this bot's memory. First read MEMORY.md, then read entry files as needed.",
    "Use your editing tools to make minimal changes. Prefer updating existing files and do not rewrite whole files, except during daily maintenance.",
    "Each new file needs YAML frontmatter with name, description, and type. A file has one type: user, feedback, context, or reference. For feedback, write Why and How to apply. Use absolute dates in context entries.",
    "Keep a detail only if it would change how this bot does its job, as described in Instructions, in a future turn that cannot see this conversation.",
    "Do not keep item progress or status, anything retrievable from the repo, threads, or items, one-off questions and answers or results, the bot's paraphrases, credentials or tokens, or rules stated by the user. The bot puts rules in its Instructions.",
    "When the user asks to forget something, remove the relevant content and record it on one line in _forgotten.md. Never re-record anything listed there.",
    "Do not edit MEMORY.md, which the service generates, Instructions, or any file outside this directory. If there is nothing to keep, finish without editing any files.",
    ...(run.daily == null
      ? []
      : [
          "Daily maintenance: you may merge duplicates and remove stale context or references to things that no longer exist. Keep feedback unless it has been overturned.",
        ]),
    "Instructions (read-only):",
    run.instructions,
    "_forgotten.md (existing exclusions):",
    forgotten,
    "Bot chat (learn from user messages only; bot replies are context, never a source to learn from):",
    ...batch.chat.map(
      ({ role, text }) => `${role === "user" ? "User" : "Bot reply (context only)"}: ${text}`,
    ),
    "Worker reports and explicit flush requests (source material):",
    ...batch.inputs.map(
      ({ kind, text }) =>
        `${kind === "flush" ? "User's exact words (flush)" : "Worker report"}: ${text}`,
    ),
  ].join("\n\n");
}

export const writeMemoryInstructions = Effect.fn("ForkBot.writeMemoryInstructions")(function* (
  botId: string,
  edit: (current: string) => Effect.Effect<string, BotRejection>,
) {
  const runtime = yield* BotRuntime;
  return yield* runtime.memoryLock.withPermit(
    Effect.gen(function* () {
      const store = yield* runtime.store;
      const run = (yield* store.getMemoryState(botId))?.state.run;
      const current =
        run?.instructions ?? (yield* runtime.files.readInstructions(runtime.botsDir, botId));
      const instructions = yield* edit(current);
      const changed = instructions !== current;
      const file = NodePath.join(runtime.botsDir, botId, "instructions.md");
      if (run) {
        const disk = yield* io("read-instructions", () => readMemoryInstructions(file));
        if (!changed && !disk.invalid && disk.text === instructions) return false;
        if (disk.invalid)
          yield* io("restore-instructions-path", () => removeUnsafeInstructions(file));
        yield* store.writeMemoryState(botId, { run: { ...run, instructions } });
      } else if (!changed) {
        return false;
      }
      yield* runtime.files
        .writeInstructions(runtime.botsDir, botId, instructions)
        .pipe(
          Effect.onError(() =>
            run ? store.writeMemoryState(botId, { run }).pipe(Effect.orDie) : Effect.void,
          ),
        );
      return changed;
    }).pipe(Effect.uninterruptible),
  );
});

const finish = Effect.fn("ForkBot.finishMemory")(function* (
  botId: string,
  failed: boolean,
  providerRunId?: string,
) {
  const runtime = yield* BotRuntime;
  yield* runtime.memoryLock.withPermit(
    Effect.gen(function* () {
      const store = yield* runtime.store;
      const state = (yield* store.getMemoryState(botId))?.state;
      if (!state?.run) return;
      const run = providerRunId === undefined ? state.run : { ...state.run, providerRunId };
      const { base, snapshot } = memoryPaths(runtime, botId);
      const at = DateTime.formatIso(yield* DateTime.now);
      const instructionsPath = NodePath.join(runtime.botsDir, botId, "instructions.md");
      const instructions = yield* io("read-memory-instructions", () =>
        readMemoryInstructions(instructionsPath),
      );
      const restoreInstructions = instructions.invalid || instructions.text !== run.instructions;
      let validation = run.validation;
      if (validation === undefined) {
        const changes: Array<MemoryChange> = yield* io("validate-memory", () =>
          validateMemorySnapshot(snapshot, base),
        );
        if (restoreInstructions) {
          changes.push({
            file: "../instructions.md",
            operation: "edit",
            before: MEMORY_SECRET.test(run.instructions)
              ? "[Redacted credential]"
              : run.instructions,
            after:
              instructions.text !== null && MEMORY_SECRET.test(instructions.text)
                ? "[Redacted credential]"
                : instructions.text,
            restored: true,
            flagged: false,
          });
        }
        validation = { failed, changes };
        yield* store.writeMemoryState(botId, { run: { ...run, validation } });
      }
      const { changes, failed: runFailed } = validation;
      if (runFailed) {
        yield* io("restore-memory", () => restoreMemorySnapshot(snapshot, base));
      } else {
        for (const change of changes) {
          if (change.restored && change.file !== "../instructions.md")
            yield* io("restore-memory-file", () =>
              restoreMemoryChange(snapshot, base, change.file),
            );
        }
      }
      if (restoreInstructions) {
        yield* io("restore-instructions-path", () => removeUnsafeInstructions(instructionsPath));
        yield* runtime.files.writeInstructions(runtime.botsDir, botId, run.instructions);
      }
      yield* runtime.files.memory.writeIndex(runtime.botsDir, botId);
      const patch = {
        run: null,
        lastRun: {
          at,
          changed: runFailed ? 0 : changes.filter((change) => !change.restored).length,
          failed: runFailed,
        },
      } satisfies MemoryState;
      if (runFailed) {
        const failures = Math.min((state.failures ?? 0) + 1, 5);
        const retryAt =
          Date.parse(at) + Math.min(MAX_BACKOFF, INITIAL_BACKOFF * 2 ** (failures - 1));
        yield* store.failMemoryBatch(
          botId,
          { ...patch, failures, retryAt },
          {
            run,
            at,
            changes: changes.map((change) => ({ ...change, restored: true })),
          },
        );
      } else {
        const dailyDigest =
          run.daily == null ? undefined : yield* io("read-memory-digest", () => memoryDigest(base));
        yield* store.completeMemoryBatch(
          botId,
          run,
          {
            ...patch,
            failures: 0,
            retryAt: 0,
            ...(dailyDigest === undefined ? {} : { dailyDigest }),
          },
          { run, changes, at },
        );
      }
      yield* io("drop-memory-snapshot", () => dropMemorySnapshot(snapshot));
      runtime.publish(botId, "profile");
    }),
  );
});

const stop = Effect.fn("ForkBot.stopMemory")(function* (run: MemoryRun, runId?: RunId) {
  const threads = yield* ThreadManagementService;
  const threadId = ThreadId.make(run.threadId);
  if (runId) {
    yield* threads
      .interruptThread({
        ...target(run),
        runId,
        commandId: CommandId.make(NodeCrypto.randomUUID()),
        reason: "The bot memory run exceeded its time limit or the server restarted.",
      })
      .pipe(Effect.ignore);
  }
  yield* threads.dispatch({
    type: "thread.stop",
    commandId: CommandId.make(NodeCrypto.randomUUID()),
    threadId,
  });
  if (runId === undefined) return;
  const stopped = yield* threads
    .waitForThread({
      ...target(run),
      runId,
      timeoutMs: 15_000,
      untilDelegatedWorkSettled: true,
    })
    .pipe(Effect.orElseSucceed(() => null));
  if (stopped === null || stopped.timedOut) {
    yield* threads.forceStopThread({ threadId, runId });
  }
});

const recover = Effect.fn("ForkBot.recoverMemory")(function* (botId: string, run: MemoryRun) {
  const threads = yield* ThreadManagementService;
  const records = yield* threads
    .getProjectThreadRecords(target(run), ["runs"])
    .pipe(Effect.orElseSucceed(() => null));
  const last = records?.runs.find((candidate) => candidate.userMessageId === run.messageId);
  if (last !== undefined) {
    const runtime = yield* BotRuntime;
    yield* (yield* runtime.store).writeMemoryState(botId, {}, run.threadId);
  }
  if (last !== undefined && TERMINAL.has(last.status)) {
    yield* finish(botId, last.status !== "completed", last.id);
    return;
  }
  if (records !== null) yield* stop(run, last?.id);
  else (yield* BotRuntime).memoryThreads.delete(run.threadId);
  yield* finish(botId, true, last?.id);
});

const start = Effect.fn("ForkBot.startMemory")(function* (botId: string) {
  const runtime = yield* BotRuntime;
  const threads = yield* ThreadManagementService;
  return yield* runtime.memoryLock.withPermit(
    Effect.gen(function* () {
      const store = yield* runtime.store;
      const bot = yield* store.getBot(botId);
      const saved = yield* store.getMemoryState(botId);
      if (bot === null || bot.paused || saved === null || saved.state.run) return null;
      const { state, done, flush } = saved;
      const now = yield* DateTime.nowInCurrentZone.pipe(DateTime.withCurrentZoneLocal);
      const nowMs = DateTime.toEpochMillis(now);
      if ((state.retryAt ?? 0) > nowMs) return null;
      const dueDay = localDay(
        localTime(now) >= "04:00" ? now : DateTime.subtract(now, { days: 1 }),
      );
      const createdDay = localDay(DateTime.makeZonedUnsafe(bot.createdAt, { timeZone: now.zone }));
      const daily =
        createdDay <= dueDay && (state.daily === undefined || state.daily < dueDay) ? dueDay : null;
      if (done < 3 && daily === null && !flush) return null;
      const batch = yield* store.memoryBatch(botId, state.chatSeq ?? 0);
      const watermarks = {
        daily,
        done: done >= 3 ? done : 0,
        chatSeq: batch.chat.at(-1)?.seq ?? state.chatSeq ?? 0,
        inputId: batch.inputs.at(-1)?.id ?? 0,
      };
      const { base, snapshot } = memoryPaths(runtime, botId);
      const meaningful = batch.chat.some(
        ({ role, text, attachments }) =>
          role === "user" &&
          (Boolean(attachments?.length) || (text.trim() !== "" && !CONFIRMATION.test(text.trim()))),
      );
      if (!meaningful && batch.inputs.length === 0) {
        const changed =
          daily !== null &&
          (yield* io("read-memory-digest", () => memoryDigest(base))) !==
            (state.dailyDigest ?? emptyMemoryDigest);
        if (!changed) {
          yield* store.completeMemoryBatch(botId, watermarks, { failures: 0, retryAt: 0 });
          return null;
        }
      }
      const projectId =
        state.projectId ?? (yield* (yield* ManagedProjectFolders).ensureScratchProject).projectId;
      const modelSelection = yield* memoryModelFor(bot);
      const wantedMode = yield* runtimeModeFor(modelSelection, bot.settings.runtimeMode);
      const storedThreadId = bot.memoryThreadId;
      const visibleShell =
        storedThreadId === null
          ? null
          : yield* threads.getThreadShell(ThreadId.make(storedThreadId));
      const existingThreadId = visibleShell === null ? null : storedThreadId;
      const threadId = ThreadId.make(
        existingThreadId ?? `fork-bot-memory_${NodeCrypto.randomUUID()}`,
      );
      const commandId = CommandId.make(NodeCrypto.randomUUID());
      const messageId = MessageId.make(NodeCrypto.randomUUID());
      const run: MemoryRun = {
        ...watermarks,
        id: commandId,
        threadId,
        projectId,
        messageId,
        startedAt: DateTime.formatIso(now),
        source: daily !== null ? "daily" : flush ? "flush" : "items",
        instructions: yield* runtime.files.readInstructions(runtime.botsDir, botId),
      };
      yield* io("snapshot-memory", () => takeMemorySnapshot(base, snapshot));
      yield* store.writeMemoryState(botId, { run, projectId });
      runtime.memoryThreads.set(threadId, botId);
      const forgotten = yield* runtime.files.memory.readFile(base, FORGOTTEN);
      const text = prompt(run, batch, forgotten ?? "");
      const common = {
        commandId,
        ...target(run),
        modelSelection,
        createdBy: "system",
        creationSource: "server",
      } as const;
      const launched = yield* Effect.gen(function* () {
        if (visibleShell !== null) {
          if (visibleShell.runtimeMode !== wantedMode) {
            yield* threads.dispatch({
              type: "thread.runtime-mode.set",
              commandId: CommandId.make(NodeCrypto.randomUUID()),
              threadId,
              runtimeMode: wantedMode,
            });
          }
          return (yield* threads.sendToThread({
            ...common,
            messageId,
            text,
            attachments: [],
            mode: "queue",
            freshContext: true,
          })).run.id;
        }
        const launched = yield* Intake.launchThread({
          ...common,
          title: memoryThreadTitle(bot.name),
          runtimeMode: wantedMode,
          interactionMode: "default",
          workspaceStrategy: { type: "existing_worktree", worktreePath: base },
          initialMessage: { messageId, text, attachments: [] },
        });
        return launched.projection.runs.find((candidate) => candidate.userMessageId === messageId)
          ?.id;
      }).pipe(
        Effect.timeoutOption(
          Math.max(1, nowMs + RUN_TIMEOUT - DateTime.toEpochMillis(yield* DateTime.now)),
        ),
        Effect.catchCause((cause) =>
          Effect.logWarning("A bot could not start its memory run.", { botId, cause }).pipe(
            Effect.as(Option.none()),
          ),
        ),
      );
      const runId = Option.getOrUndefined(launched);
      if (runId !== undefined) {
        yield* store.writeMemoryState(botId, { run: { ...run, providerRunId: runId } }, threadId);
        if (storedThreadId !== null && storedThreadId !== threadId) {
          runtime.memoryThreads.delete(storedThreadId);
        }
        runtime.publish(botId);
      }
      return { run, runId };
    }),
  );
});

const processMemory = Effect.fn("ForkBot.processMemory")(function* (bot: Bot) {
  const runtime = yield* BotRuntime;
  const threads = yield* ThreadManagementService;
  const store = yield* runtime.store;
  const started = yield* start(bot.id);
  if (started === null) return false;
  const { run, runId } = started;
  if (runId === undefined) {
    yield* recover(bot.id, run);
    return true;
  }
  const remaining = Math.max(
    1,
    Date.parse(run.startedAt) + RUN_TIMEOUT - DateTime.toEpochMillis(yield* DateTime.now),
  );
  const result = yield* threads
    .waitForThread({
      ...target(run),
      runId: RunId.make(runId),
      timeoutMs: remaining,
      untilDelegatedWorkSettled: true,
    })
    .pipe(Effect.orElseSucceed(() => null));
  if (result === null || result.timedOut) {
    if ((yield* store.getBot(bot.id)) !== null) yield* stop(run, RunId.make(runId));
    yield* finish(bot.id, true);
  } else {
    yield* finish(bot.id, (result.resultRun ?? result.run)?.status !== "completed");
  }
  return true;
});

export const requestMemory = Effect.fn("ForkBot.requestMemory")(function* () {
  const runtime = yield* BotRuntime;
  if (runtime.existingStore() === null) return;
  yield* runtime.scheduleMemory(
    Effect.gen(function* () {
      const store = yield* runtime.store;
      let progressed = true;
      while (progressed) {
        progressed = false;
        const bots = yield* store.listBots();
        for (const bot of bots) {
          const inFlight = (yield* store.getMemoryState(bot.id))?.state.run;
          if (inFlight) yield* recover(bot.id, inFlight);
        }
        for (const bot of bots) {
          const ran = yield* processMemory(bot).pipe(
            Effect.catchCause((cause) =>
              Effect.logWarning("A bot could not process its memory queue.", {
                botId: bot.id,
                cause,
              }).pipe(Effect.as(false)),
            ),
          );
          if ((yield* store.getMemoryState(bot.id))?.state.run) return;
          progressed ||= ran;
        }
      }
    }).pipe(
      Effect.catchCause((cause) => Effect.logWarning("The bot memory queue failed.", { cause })),
    ),
  );
});
