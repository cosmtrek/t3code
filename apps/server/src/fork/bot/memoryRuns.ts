// oxlint-disable effecttsgo/node-builtin-import -- Paths and run identities use the host representation.
import * as NodeCrypto from "node:crypto";
import * as NodePath from "node:path";
import { CommandId, MessageId, ProjectId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import { ThreadManagementService } from "../../orchestration-v2/ThreadManagementService.ts";
import * as Intake from "../../orchestration-v2/ThreadMessageIntake.ts";
import { ManagedProjectFolders } from "../../project/ManagedProjectFolders.ts";
import { BotRuntime, migrateBotWorkspace } from "./BotRuntime.ts";
import { BotOperationError, type BotRejection } from "./errors.ts";
import {
  dropMemorySnapshot,
  emptyMemoryDigest,
  hasMemorySnapshot,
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
const FLUSH_RETRIES = 3;
const MAX_BACKOFF = 6 * 60 * 60_000;
const TERMINAL = new Set<string>(TERMINAL_RUN_STATUSES);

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

const memoryCriteria = [
  "Keep a detail only if it would change how this bot does its job, as described in Instructions, in a future turn that cannot see this conversation.",
  "Do not keep item progress or status, anything retrievable from the repo, threads, or items, one-off questions and answers or results, the bot's paraphrases, credentials or tokens, or explicit standing rules, which belong in Instructions.",
  "When the user asks to forget something, delete the entry if it is entirely about that detail, or remove the relevant content from a shared entry. Leave no record of the forgotten detail or of the deletion in memory files.",
  "Learn from user messages and worker reports. Bot replies are context only and never a source to learn from.",
  "Use user for lasting preferences or facts about the user, feedback for a correction or validated approach (retain what went wrong and why it matters, even when it implies a better way to work), project for durable project facts such as ownership, deadlines, constraints, or decisions, and reference for pointers to external resources.",
] as const;

export function buildMemoryWritePrompt(
  run: Pick<MemoryRun, "instructions" | "daily">,
  batch: Pick<Batch, "chat" | "inputs">,
  focus: string | undefined,
) {
  return [
    ...(focus === undefined ? [] : [focus]),
    "Update this bot's memory. First read MEMORY.md, then read entry files as needed.",
    "Use your editing tools to make minimal changes. Prefer updating existing files and do not rewrite whole files, except during daily maintenance.",
    "Start each entry with this YAML frontmatter shape. Replace the example values and put type under metadata:",
    "---\nname: Staging ownership\ndescription: Who owns the staging environment\nmetadata:\n  type: project\n---",
    "A file has one type: user, feedback, project, or reference. For feedback, write Why and How to apply. Use absolute dates in project entries.",
    "You can link related entries in the body using [[file-stem]], the filename without .md.",
    ...memoryCriteria,
    "Do not edit MEMORY.md, which the service generates, Instructions, or any file outside this directory. If there is nothing to keep, finish without editing any files.",
    ...(run.daily == null
      ? []
      : [
          "Daily maintenance: you may merge duplicates and remove stale project facts or references to things that no longer exist. Keep feedback unless it has been overturned.",
        ]),
    "Instructions (read-only):",
    run.instructions,
    "Bot chat (learn from user messages only; bot replies are context, never a source to learn from):",
    ...batch.chat.map(
      ({ role, text }) => `${role === "user" ? "User" : "Bot reply (context only)"}: ${text}`,
    ),
    "Worker reports (source material):",
    ...batch.inputs
      .filter(({ kind }) => kind === "worker")
      .map(({ text }) => `Worker report: ${text}`),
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
  recovery?: { providerRunId: string | undefined },
) {
  const runtime = yield* BotRuntime;
  yield* runtime.memoryLock.withPermit(
    Effect.gen(function* () {
      const store = yield* runtime.store;
      const state = (yield* store.getMemoryState(botId))?.state;
      if (!state?.run) return;
      const providerRunId = recovery?.providerRunId;
      const run = providerRunId === undefined ? state.run : { ...state.run, providerRunId };
      const { base, snapshot } = memoryPaths(runtime, botId);
      const at = DateTime.formatIso(yield* DateTime.now);
      const snapshotExists = yield* io("check-memory-snapshot", () => hasMemorySnapshot(snapshot));
      if (!snapshotExists) {
        yield* Effect.logWarning("The bot memory snapshot is missing.", { botId, runId: run.id });
      }
      const instructionsPath = NodePath.join(runtime.botsDir, botId, "instructions.md");
      const instructions = yield* io("read-memory-instructions", () =>
        readMemoryInstructions(instructionsPath),
      );
      const restoreInstructions = instructions.invalid || instructions.text !== run.instructions;
      let validation = snapshotExists ? run.validation : undefined;
      if (validation === undefined) {
        const changes: Array<MemoryChange> = snapshotExists
          ? yield* io("validate-memory", () => validateMemorySnapshot(snapshot, base))
          : [];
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
        validation = { failed: failed || !snapshotExists, changes };
        yield* store.writeMemoryState(botId, { run: { ...run, validation } });
      }
      const { changes } = validation;
      // A flush whose every edit was rejected kept none of the user's words; retry it a few times.
      const flushRejected =
        run.source === "flush" &&
        (state.failures ?? 0) < FLUSH_RETRIES &&
        changes.some((change) => change.restored && change.file !== "../instructions.md") &&
        changes.every((change) => change.restored);
      const runFailed = validation.failed || flushRejected;
      if (snapshotExists && runFailed) {
        yield* io("restore-memory", () => restoreMemorySnapshot(snapshot, base));
      } else if (!runFailed) {
        for (const change of changes) {
          if (change.restored && change.file !== "../instructions.md") {
            yield* io("restore-memory-file", () =>
              restoreMemoryChange(snapshot, base, change.file),
            );
          } else if (change.normalized && change.after !== null) {
            yield* runtime.files.memory.writeAtomic(
              NodePath.join(base, change.file),
              change.after,
              NodePath.dirname(base),
            );
          }
        }
      }
      if (restoreInstructions) {
        yield* io("restore-instructions-path", () => removeUnsafeInstructions(instructionsPath));
        yield* runtime.files.writeInstructions(runtime.botsDir, botId, run.instructions);
      }
      if (snapshotExists) {
        if (recovery === undefined) {
          yield* runtime.files.memory.writeIndex(runtime.botsDir, botId);
        } else {
          yield* migrateBotWorkspace(runtime.files, runtime.botsDir, store, botId);
        }
      }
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
  const runtime = yield* BotRuntime;
  // The records reader can report a missing projection row as a load error.
  const shell = yield* threads.getThreadShell(ThreadId.make(run.threadId));
  const load = () =>
    threads
      .getProjectThreadRecords(target(run), ["runs"])
      .pipe(Effect.catchTags({ ThreadManagementThreadNotFoundError: () => Effect.succeed(null) }));
  const records = shell === null ? null : yield* load();
  const last = records?.runs.find((candidate) => candidate.userMessageId === run.messageId);
  if (last !== undefined) {
    yield* (yield* runtime.store).writeMemoryState(botId, {}, run.threadId);
  }
  if (last !== undefined && TERMINAL.has(last.status)) {
    yield* finish(botId, last.status !== "completed", { providerRunId: last.id });
    return;
  }
  if (records !== null) {
    yield* stop(run, last?.id);
    if (last !== undefined) {
      const stopped = (yield* load())?.runs.find((candidate) => candidate.id === last.id);
      if (stopped !== undefined && !TERMINAL.has(stopped.status)) return;
    }
  } else {
    runtime.memoryThreads.delete(run.threadId);
  }
  yield* finish(botId, true, { providerRunId: last?.id });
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
      if (done < 3 && daily === null && !flush && !state.pending) return null;
      const batch = yield* store.memoryBatch(botId, state.chatSeq ?? 0);
      const watermarks = {
        daily,
        done: done >= 3 ? done : 0,
        chatSeq: batch.chat.at(-1)?.seq ?? state.chatSeq ?? 0,
        inputId: batch.inputs.at(-1)?.id ?? 0,
        more: batch.more,
      };
      const { base, snapshot } = memoryPaths(runtime, botId);
      const flushMessages = batch.inputs.filter(({ kind }) => kind === "flush");
      const dailyChanged =
        daily !== null &&
        flushMessages.length === 0 &&
        (yield* io("read-memory-digest", () => memoryDigest(base))) !==
          (state.dailyDigest ?? emptyMemoryDigest);
      const hasInput = batch.chat.length > 0 || batch.inputs.length > 0;
      if (!dailyChanged && !hasInput) {
        yield* store.completeMemoryBatch(botId, watermarks, { failures: 0, retryAt: 0 });
        return null;
      }
      const instructions = yield* runtime.files.readInstructions(runtime.botsDir, botId);
      const focus =
        flushMessages.length > 0
          ? ["User's exact words (flush):", ...flushMessages.map(({ text }) => text)].join("\n\n")
          : undefined;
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
      const startedAt = yield* DateTime.now;
      const run: MemoryRun = {
        ...watermarks,
        id: commandId,
        threadId,
        projectId,
        messageId,
        startedAt: DateTime.formatIso(startedAt),
        source: daily !== null ? "daily" : flushMessages.length > 0 ? "flush" : "items",
        instructions,
      };
      yield* io("snapshot-memory", () => takeMemorySnapshot(base, snapshot));
      yield* store.writeMemoryState(botId, { run, projectId });
      runtime.memoryThreads.set(threadId, botId);
      const text = buildMemoryWritePrompt(run, batch, focus);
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
          Math.max(
            1,
            DateTime.toEpochMillis(startedAt) +
              RUN_TIMEOUT -
              DateTime.toEpochMillis(yield* DateTime.now),
          ),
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
      const failedBots = new Set<string>();
      let progressed = true;
      while (progressed) {
        progressed = false;
        const bots = yield* store.listBots();
        for (const bot of bots) {
          if (failedBots.has(bot.id)) continue;
          const ran = yield* Effect.gen(function* () {
            const inFlight = (yield* store.getMemoryState(bot.id))?.state.run;
            if (inFlight) yield* recover(bot.id, inFlight);
            return yield* processMemory(bot);
          }).pipe(
            Effect.catchCause((cause) => {
              failedBots.add(bot.id);
              return Effect.logWarning("A bot could not process its memory queue.", {
                botId: bot.id,
                cause,
              }).pipe(Effect.as(false));
            }),
          );
          progressed ||= ran;
        }
      }
    }).pipe(
      Effect.catchCause((cause) => Effect.logWarning("The bot memory queue failed.", { cause })),
    ),
  );
});
