/**
 * Holds the bot store for the life of the server, under `<stateDir>/bots/`. Nothing is opened
 * until the first bot exists, so an environment without bots runs none of this.
 */

import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Latch from "effect/Latch";
import * as Fiber from "effect/Fiber";
import * as Scope from "effect/Scope";
import * as Layer from "effect/Layer";
import * as Semaphore from "effect/Semaphore";
import type { BotScope } from "@t3tools/fork-client/sse";

import * as ServerConfig from "../../config.ts";
import * as BotFiles from "./BotFiles.ts";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import type * as PlatformError from "effect/PlatformError";
import * as BotStore from "./store.ts";

/** `bots` says a bot changed, so views refetch; `bot-activity` carries its turn's latest line. */
export type BotEvent =
  | { readonly type: "bots"; readonly botId: string; readonly scope?: BotScope }
  | {
      readonly type: "bot-activity";
      readonly botId: string;
      readonly threadId: string;
      readonly text: string;
      readonly step?: unknown;
    };

interface Activity {
  readonly threadId: string;
  readonly key: string;
  readonly text: string;
  /** A tool call's item, for clients to label; absent for a message's line. */
  readonly step?: unknown;
  /** The working span it belongs to, by when that started. */
  readonly since: string;
}

export class BotRuntimeError extends Schema.TaggedError<BotRuntimeError>()("BotRuntimeError", {
  cause: Schema.Defect(),
}) {
  override get message() {
    return "The bot runtime could not acquire its resources.";
  }
}

export class BotRuntime extends Context.Service<
  BotRuntime,
  {
    readonly files: BotFiles.BotFiles["Service"];
    readonly botsDir: string;
    /** The `t3bot` tool, written by `ensureCli`. */
    readonly cliPath: string;
    /** Writes the tool once per server run, so it matches this server. */
    readonly ensureCli: Effect.Effect<void, BotRuntimeError | PlatformError.PlatformError>;
    /** The store, or null while no bot was ever created. */
    readonly existingStore: () => BotStore.BotStore["Service"] | null;
    /** The store, created on first use. */
    readonly store: Effect.Effect<BotStore.BotStore["Service"], BotRuntimeError>;
    /** Opens once a bot exists; event following waits on it. */
    readonly active: Latch.Latch;
    /** Starting and ending turns, one at a time, so a bot never runs two. */
    readonly continuationScope: Scope.Scope;
    readonly continuationWaits: Map<
      string,
      {
        readonly runId: string;
        readonly kind: "continuation" | "backoff";
        readonly fiber: Fiber.Fiber<void>;
      }
    >;
    readonly turnLock: Semaphore.Semaphore;
    /** Keeps ownership and earlier-thread context in the same order for concurrent starts. */
    readonly threadStartLock: Semaphore.Semaphore;
    readonly memoryLock: Semaphore.Semaphore;
    readonly scheduleMemory: <R>(
      work: Effect.Effect<void, never, R>,
    ) => Effect.Effect<void, never, R>;
    readonly memoryThreads: Map<string, string>;
    readonly scheduleMessageDelivery: <R>(
      botId: string,
      deliver: Effect.Effect<void, never, R>,
    ) => Effect.Effect<Fiber.Fiber<void>, never, R>;
    /** Work thread id to bot id, for one lookup per domain event. */
    readonly workThreads: Map<string, string>;
    /** Threads bots started, by id, to the bot that owns each. */
    readonly ownedThreads: Map<string, string>;
    /** By bot: the latest line its work thread or a thread it follows `now` showed, in memory only. */
    readonly activity: Map<string, Activity>;
    /** By bot: up to 5 recent distinct activity steps for the current working span, newest last. */
    readonly recentActivity: Map<string, ReadonlyArray<Activity>>;
    readonly publish: (botId: string, scope?: BotScope) => void;
    readonly publishActivity: (botId: string, activity: Activity) => void;
    readonly subscribe: (listener: (event: BotEvent) => void) => () => void;
  }
>()("t3/fork/bot/BotRuntime") {}

export const migrateBotWorkspace = Effect.fn("BotRuntime.migrateBotWorkspace")(function* (
  files: BotFiles.BotFiles["Service"],
  botsDir: string,
  store: BotStore.BotStore["Service"],
  botId: string,
) {
  const facts = yield* store.listLegacyMemory(botId);
  yield* files.memory.migrate(botsDir, botId, facts);
  if (facts.length > 0) yield* store.clearLegacyMemory(botId);
  yield* files.renameInstructions(botsDir, botId);
  yield* files.memory.writeIndex(botsDir, botId);
});

export function makeMessageDelivery(scope: Scope.Scope) {
  const pending = new Map<string, Deferred.Deferred<void>>();
  return Effect.fn("BotRuntime.scheduleMessageDelivery")(function* <R>(
    botId: string,
    deliver: Effect.Effect<void, never, R>,
  ) {
    const done = yield* Deferred.make<void>();
    const previous = pending.get(botId);
    pending.set(botId, done);
    return yield* (previous ? Deferred.await(previous) : Effect.void).pipe(
      Effect.andThen(deliver),
      Effect.ensuring(
        Effect.sync(() => {
          if (pending.get(botId) === done) pending.delete(botId);
          Deferred.doneUnsafe(done, Effect.void);
        }),
      ),
      Effect.forkIn(scope),
    );
  }, Effect.uninterruptible);
}

export function makeMemoryScheduler(scope: Scope.Scope) {
  let memoryRunning = false;
  let memoryRequested = false;
  const scheduleMemory = Effect.fn("BotRuntime.scheduleMemory")(function* <R>(
    work: Effect.Effect<void, never, R>,
  ) {
    memoryRequested = true;
    if (memoryRunning) return;
    memoryRunning = true;
    return yield* Effect.gen(function* () {
      while (memoryRequested) {
        memoryRequested = false;
        yield* work;
      }
    }).pipe(
      Effect.ensuring(
        Effect.sync(() => {
          memoryRunning = false;
        }),
      ),
      Effect.interruptible,
      Effect.forkIn(scope),
    );
  }, Effect.uninterruptible);
  return scheduleMemory;
}

const make = Effect.gen(function* () {
  const config = yield* ServerConfig.ServerConfig;
  const scope = yield* Scope.Scope;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const files = yield* BotFiles.BotFiles;
  const botsDir = path.join(config.stateDir, "bots");
  const storePath = path.join(botsDir, "bots.sqlite");
  let store: BotStore.BotStore["Service"] | null = null;
  let closed = false;
  const resourceLock = yield* Semaphore.make(1);
  yield* Effect.addFinalizer(() =>
    resourceLock.withPermit(
      Effect.sync(() => {
        closed = true;
        store = null;
      }),
    ),
  );
  const getStore = resourceLock.withPermit(
    Effect.gen(function* () {
      if (closed)
        return yield* new BotRuntimeError({ cause: new Error("The bot runtime is closed.") });
      store ??= yield* BotStore.make(storePath).pipe(
        Scope.provide(scope),
        Effect.provideService(FileSystem.FileSystem, fs),
        Effect.provideService(Path.Path, path),
        Effect.mapError((cause) => new BotRuntimeError({ cause })),
      );
      return store;
    }),
  );
  if (yield* fs.exists(storePath).pipe(Effect.orElseSucceed(() => false))) yield* getStore;
  const restored = yield* Effect.gen(function* () {
    const existing = store;
    return {
      database: existing,
      bots: existing === null ? [] : yield* existing.listBots(),
      threads: existing === null ? [] : yield* existing.listThreads(),
    };
  }).pipe(Effect.mapError((cause) => new BotRuntimeError({ cause })));
  const { database } = restored;
  const memoryThreads = new Map<string, string>();
  if (database !== null) {
    for (const bot of restored.bots) {
      if (bot.memoryThreadId !== null) memoryThreads.set(bot.memoryThreadId, bot.id);
      yield* Effect.gen(function* () {
        const memory = yield* database.getMemoryState(bot.id);
        if (memory?.state.run) {
          memoryThreads.set(memory.state.run.threadId, bot.id);
          return;
        }
        yield* migrateBotWorkspace(files, botsDir, database, bot.id);
      }).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("A bot could not migrate its workspace.", { botId: bot.id, cause }),
        ),
      );
    }
  }
  const workThreads = new Map<string, string>();
  for (const bot of restored.bots) {
    if (bot.workThreadId !== null && bot.workProjectId !== null)
      workThreads.set(bot.workThreadId, bot.id);
  }
  const ownedThreads = new Map(
    restored.threads.map((thread) => [thread.threadId, thread.botId] as const),
  );
  const active = yield* Latch.make(restored.bots.length > 0);
  const turnLock = yield* Semaphore.make(1);
  const threadStartLock = yield* Semaphore.make(1);
  const memoryLock = yield* Semaphore.make(1);
  const scheduleMemory = makeMemoryScheduler(scope);
  const listeners = new Set<(event: BotEvent) => void>();
  const activity = new Map<string, Activity>();
  const recentActivity = new Map<string, ReadonlyArray<Activity>>();
  let cliWritten = false;

  return {
    botsDir,
    files,
    cliPath: path.join(botsDir, "bin", "t3bot"),
    ensureCli: Effect.suspend(() =>
      closed
        ? Effect.fail(new BotRuntimeError({ cause: new Error("The bot runtime is closed.") }))
        : resourceLock
            .withPermit(
              Effect.gen(function* () {
                if (closed)
                  return yield* new BotRuntimeError({
                    cause: new Error("The bot runtime is closed."),
                  });
                if (cliWritten) return;
                yield* files.writeCli(botsDir, config.stateDir);
                cliWritten = true;
              }),
            )
            .pipe(Effect.forkIn(scope), Effect.flatMap(Fiber.join)),
    ),
    existingStore: () => store,
    store: Effect.suspend(() =>
      closed
        ? Effect.fail(new BotRuntimeError({ cause: new Error("The bot runtime is closed.") }))
        : getStore.pipe(Effect.forkIn(scope), Effect.flatMap(Fiber.join)),
    ),
    active,
    continuationScope: scope,
    continuationWaits: new Map(),
    turnLock,
    threadStartLock,
    memoryLock,
    memoryThreads,
    scheduleMemory: (work) => scheduleMemory(work).pipe(Effect.asVoid),
    scheduleMessageDelivery: makeMessageDelivery(scope),
    workThreads,
    ownedThreads,
    activity,
    recentActivity,
    publish: (botId, scope) => {
      const event = { type: "bots" as const, botId, ...(scope === undefined ? {} : { scope }) };
      for (const listener of listeners) listener(event);
    },
    publishActivity: (botId, latest) => {
      activity.set(botId, latest);
      const prior = recentActivity.get(botId);
      const sameSpan = prior && prior[0]?.since === latest.since ? prior : [];
      const deduped = sameSpan.filter((entry) => entry.key !== latest.key);
      recentActivity.set(botId, [...deduped, latest].slice(-5));
      const { threadId, text, step } = latest;
      for (const listener of listeners) {
        listener({
          type: "bot-activity",
          botId,
          threadId,
          text,
          ...(step === undefined ? {} : { step }),
        });
      }
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  } satisfies BotRuntime["Service"];
});

export const layer = Layer.effect(BotRuntime, make);
