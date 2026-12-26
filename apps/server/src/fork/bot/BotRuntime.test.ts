// oxlint-disable effecttsgo/node-builtin-import -- Real temporary files and database handles verify acquisition and cleanup.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";

import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as PlatformError from "effect/PlatformError";
import * as Result from "effect/Result";
import * as Scope from "effect/Scope";
import { vi } from "vite-plus/test";

import * as ServerConfig from "../../config.ts";
import * as BotFiles from "./BotFiles.ts";
import * as BotRuntime from "./BotRuntime.ts";
import * as BotStore from "./store.ts";

const setup = Effect.gen(function* () {
  const root = yield* Effect.promise(() =>
    NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "bot-runtime-")),
  );
  yield* Effect.addFinalizer(() =>
    Effect.promise(() => NodeFSP.rm(root, { recursive: true, force: true })),
  );
  const scope = yield* Scope.make();
  yield* Effect.addFinalizer(() => Scope.close(scope, Exit.void));
  const fs = yield* FileSystem.FileSystem;
  const build = (fileSystem = fs) =>
    Layer.build(
      BotRuntime.layer.pipe(
        Layer.provide(BotFiles.layer),
        Layer.provide(ServerConfig.layerTest(root, root)),
        Layer.provideMerge(Layer.succeed(FileSystem.FileSystem, fileSystem)),
      ),
    ).pipe(
      Scope.provide(scope),
      Effect.map((context) => Context.get(context, BotRuntime.BotRuntime)),
    );
  return { root, scope, fs, build };
});

describe("BotRuntime", () => {
  it.effect("opens the lazy store once and closes it with the owning scope", () =>
    Effect.gen(function* () {
      const h = yield* setup;
      using close = vi.spyOn(NodeSqlite.DatabaseSync.prototype, "close");
      const runtime = yield* h.build();
      expect(runtime.existingStore()).toBeNull();
      expect(yield* h.fs.exists(runtime.botsDir)).toBe(false);
      const stores = yield* Effect.all([runtime.store, runtime.store], {
        concurrency: "unbounded",
      });
      expect(stores[0]).toBe(stores[1]);
      yield* Scope.close(h.scope, Exit.void);
      expect(close).toHaveBeenCalledTimes(1);
      expect(runtime.existingStore()).toBeNull();
      expect(Exit.isFailure(yield* Effect.exit(runtime.store))).toBe(true);
      expect(close).toHaveBeenCalledTimes(1);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("resumes the file and SQLite migration after an interrupted facts write", () =>
    Effect.gen(function* () {
      const h = yield* setup;
      const botsDir = NodePath.join(h.root, "userdata", "bots");
      const dbPath = NodePath.join(botsDir, "bots.sqlite");
      const botDir = NodePath.join(botsDir, "legacy");
      const workspace = NodePath.join(botDir, "workspace");
      const memory = NodePath.join(workspace, "memory");
      const notes = NodePath.join(workspace, "notes");
      yield* Effect.scoped(
        Effect.gen(function* () {
          const store = yield* BotStore.make(dbPath);
          for (const id of ["legacy", "new"]) {
            yield* store.createBot(
              {
                id,
                name: id,
                modelSelection: { instanceId: ProviderInstanceId.make("test"), model: "test" },
                createdAt: "2026-12-05T00:00:00.000Z",
              },
              "auto",
            );
          }
        }),
      );
      const insertFacts = () => {
        using db = new NodeSqlite.DatabaseSync(dbPath);
        const insert = db.prepare("INSERT INTO memory (bot_id, text) VALUES (?, ?)");
        insert.run("legacy", "First fact");
        insert.run("legacy", "Second fact\nwith detail");
      };
      const remainingFacts = () => {
        using db = new NodeSqlite.DatabaseSync(dbPath, { readOnly: true });
        return db
          .prepare("SELECT text FROM memory ORDER BY id")
          .all()
          .map((row) => row.text);
      };
      insertFacts();
      const put = (dir: string, name: string, text: string) =>
        h.fs.writeFileString(NodePath.join(dir, name), text);
      yield* h.fs.makeDirectory(notes, { recursive: true });
      yield* h.fs.makeDirectory(memory);
      yield* put(botDir, "role.md", "Watch CI.\n\n## For workers\nRun tests.");
      const second = NodePath.join(botsDir, "new");
      yield* h.fs.makeDirectory(second);
      yield* put(second, "role.md", "Old");
      yield* put(second, "instructions.md", "Already upgraded");
      const secondNotes = NodePath.join(second, "workspace", "notes");
      yield* h.fs.makeDirectory(secondNotes, { recursive: true });
      yield* put(secondNotes, "successful.md", "This bot still migrates.");
      yield* put(
        memory,
        "plan.md",
        "---\nname: Current plan\ndescription: Current\ntype: user\n---\nExisting",
      );
      yield* put(
        memory,
        "facts.md",
        "---\nname: Existing facts\ndescription: Existing\ntype: context\n---\nKeep this file.",
      );
      yield* put(notes, "plan.md", "\n  " + "字".repeat(130) + "\nFull plan.");
      const tagged =
        "---\nname: Handbook\ndescription: Team norms\ntype: feedback\n---\nHandbook body";
      yield* put(notes, "handbook.md", tagged);
      yield* put(memory, "_forgotten.md", "Old exclusion");
      yield* put(notes, "facts.md", "A legacy note with the reserved name");
      yield* put(notes, "MEMORY.md", "A legacy note with the index name");
      yield* h.fs.writeFile(NodePath.join(notes, "raw.bin"), new Uint8Array([0, 255, 128, 13]));

      const interrupted = PlatformError.systemError({
        _tag: "Unknown",
        module: "FileSystem",
        method: "rename",
        pathOrDescriptor: memory,
      });
      const failing = FileSystem.FileSystem.of({
        ...h.fs,
        rename: (from, to) =>
          h.fs
            .rename(from, to)
            .pipe(
              Effect.andThen(
                to === NodePath.join(memory, "facts.md") ? Effect.fail(interrupted) : Effect.void,
              ),
            ),
      });
      const partial = yield* h.build(failing);
      expect(
        (yield* partial.files.memory.listEntries(botsDir, "new")).map((entry) => entry.file),
      ).toEqual(["successful.md"]);
      expect(remainingFacts()).toEqual(["First fact", "Second fact\nwith detail"]);
      expect(yield* h.fs.exists(notes)).toBe(false);
      expect(yield* h.fs.exists(NodePath.join(botDir, "role.md"))).toBe(true);
      const factsPath = NodePath.join(memory, "facts.md");
      const facts = yield* h.fs.readFileString(factsPath);
      expect(facts).toContain(
        "description: Facts saved before the memory migration.\nmetadata:\n  type: project",
      );
      expect(facts).toContain("- First fact\n- Second fact\n  with detail\n");
      yield* h.fs.writeFileString(
        factsPath,
        facts.replace("\nmetadata:\n  type: project", "\ntype: context"),
      );

      const runtime = yield* h.build();
      expect(remainingFacts()).toEqual([]);
      expect(yield* h.fs.readFileString(factsPath)).toBe(facts);
      expect(yield* runtime.files.readInstructions(botsDir, "legacy")).toBe(
        "Watch CI.\n\n## For workers\nRun tests.",
      );
      expect(yield* h.fs.exists(NodePath.join(botDir, "role.md"))).toBe(false);
      expect(yield* runtime.files.readInstructions(botsDir, "new")).toBe("Already upgraded");
      expect(yield* h.fs.readFileString(NodePath.join(second, "role.md"))).toBe("Old");
      expect(yield* h.fs.readFileString(NodePath.join(memory, "handbook.md"))).toBe(
        tagged.replace("\ntype: feedback", "\nmetadata:\n  type: feedback"),
      );
      expect(yield* h.fs.readFileString(NodePath.join(memory, "facts-3.md"))).toContain(
        "metadata:\n  type: project\n---\nKeep this file.",
      );
      expect(yield* h.fs.readFileString(NodePath.join(memory, "plan.md"))).toContain(
        "metadata:\n  type: user\n---\nExisting",
      );
      expect(yield* h.fs.exists(NodePath.join(memory, "_forgotten.md"))).toBe(false);
      expect(Array.from(yield* h.fs.readFile(NodePath.join(memory, "raw.bin")))).toEqual([
        0, 255, 128, 13,
      ]);
      const entries = yield* runtime.files.memory.listEntries(botsDir, "legacy");
      expect(entries.find((entry) => entry.file === "plan-2.md")).toMatchObject({
        name: "plan",
        description: "字".repeat(120),
        type: "reference",
      });
      const indexPath = NodePath.join(memory, "MEMORY.md");
      const index = yield* h.fs.readFileString(indexPath);
      expect(index).toContain("- [Current plan](plan.md) — Current");
      expect(index).toContain("- [Handbook](handbook.md) — Team norms");
      expect(index).toContain("- [facts](facts-2.md) — A legacy note with the reserved name");
      expect(index).toContain("- [MEMORY](MEMORY-2.md) — A legacy note with the index name");
      expect(index).not.toContain("raw.bin");
      const files = yield* h.fs.readDirectory(memory);
      yield* h.build();
      expect(yield* h.fs.readDirectory(memory)).toEqual(files);
      expect(yield* h.fs.readFileString(indexPath)).toBe(index);
      expect(remainingFacts()).toEqual([]);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("keeps credentials from legacy notes out of descriptions and the generated index", () =>
    Effect.gen(function* () {
      const h = yield* setup;
      const botsDir = NodePath.join(h.root, "userdata", "bots");
      yield* Effect.scoped(
        Effect.gen(function* () {
          const store = yield* BotStore.make(NodePath.join(botsDir, "bots.sqlite"));
          yield* store.createBot(
            {
              id: "legacy",
              name: "Legacy",
              modelSelection: { instanceId: ProviderInstanceId.make("test"), model: "test" },
              createdAt: "2026-12-05T00:00:00.000Z",
            },
            "auto",
          );
        }),
      );
      const notes = NodePath.join(botsDir, "legacy", "workspace", "notes");
      const credential = "ghp_abcdefghijklmnopqrstuvwxyz012345";
      yield* h.fs.makeDirectory(notes, { recursive: true });
      yield* h.fs.writeFileString(
        NodePath.join(notes, "legacy.md"),
        `${credential}\nOriginal body.`,
      );
      const runtime = yield* h.build();
      const memory = runtime.files.memory.memoryPath(botsDir, "legacy");
      expect(yield* runtime.files.memory.listEntries(botsDir, "legacy")).toMatchObject([
        { file: "legacy.md", description: "Migrated workspace note." },
      ]);
      expect(yield* h.fs.readFileString(NodePath.join(memory, "MEMORY.md"))).not.toContain(
        credential,
      );
      expect(yield* h.fs.readFileString(NodePath.join(memory, "legacy.md"))).toContain(
        `\n\n${credential}\nOriginal body.`,
      );
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("interrupts delivery fibers when the runtime scope closes", () =>
    Effect.gen(function* () {
      const h = yield* setup;
      const runtime = yield* h.build();
      const started = yield* Deferred.make<void>();
      const first = yield* Effect.scoped(
        runtime.scheduleMessageDelivery(
          "bot",
          Deferred.succeed(started, undefined).pipe(Effect.andThen(Effect.never)),
        ),
      );
      yield* Deferred.await(started);
      const deliverNext = vi.fn();
      const next = yield* runtime.scheduleMessageDelivery("bot", Effect.sync(deliverNext));
      yield* Scope.close(h.scope, Exit.void);
      expect(Exit.isFailure(yield* Fiber.await(first))).toBe(true);
      expect(Exit.isFailure(yield* Fiber.await(next))).toBe(true);
      expect(deliverNext).not.toHaveBeenCalled();
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("interrupts a pending store directory acquisition when its scope closes", () =>
    Effect.gen(function* () {
      const h = yield* setup;
      const started = yield* Deferred.make<void>();
      let released = false;
      const runtime = yield* h.build(
        FileSystem.FileSystem.of({
          ...h.fs,
          makeDirectory: (directory, options) =>
            directory !== NodePath.join(h.root, "userdata", "bots")
              ? h.fs.makeDirectory(directory, options)
              : Deferred.succeed(started, undefined).pipe(
                  Effect.andThen(Effect.never),
                  Effect.ensuring(
                    Effect.sync(() => {
                      released = true;
                    }),
                  ),
                ),
        }),
      );
      const opening = yield* runtime.store.pipe(Effect.exit, Effect.forkChild);
      yield* Deferred.await(started);
      yield* Scope.close(h.scope, Exit.void);
      expect(released).toBe(true);
      expect(Exit.isFailure(yield* Fiber.join(opening))).toBe(true);
      expect(runtime.existingStore()).toBeNull();
      expect(Exit.isFailure(yield* Effect.exit(runtime.store))).toBe(true);
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("shares concurrent CLI writes and retries a typed write failure", () =>
    Effect.gen(function* () {
      const h = yield* setup;
      const started = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();
      let calls = 0;
      const failure = PlatformError.systemError({
        _tag: "Unknown",
        module: "FileSystem",
        method: "writeFile",
        pathOrDescriptor: h.root,
        cause: new Error("injected"),
      });
      const runtime = yield* h.build(
        FileSystem.FileSystem.of({
          ...h.fs,
          writeFileString: (file, data, options) =>
            Effect.gen(function* () {
              if (file.endsWith("t3bot.mjs")) {
                calls++;
                if (calls === 1) {
                  yield* Deferred.succeed(started, undefined);
                  yield* Deferred.await(release);
                  return yield* failure;
                }
              }
              return yield* h.fs.writeFileString(file, data, options);
            }),
        }),
      );
      const first = yield* runtime.ensureCli.pipe(Effect.result, Effect.forkChild);
      yield* Deferred.await(started);
      const second = yield* runtime.ensureCli.pipe(Effect.forkChild);
      yield* Deferred.succeed(release, undefined);
      const result = yield* Fiber.join(first);
      expect(Result.isFailure(result)).toBe(true);
      yield* Fiber.join(second);
      yield* Effect.all([runtime.ensureCli, runtime.ensureCli], { concurrency: "unbounded" });
      expect(calls).toBe(2);
      expect(yield* h.fs.exists(runtime.cliPath)).toBe(true);
      yield* Scope.close(h.scope, Exit.void);
      expect(Exit.isFailure(yield* Effect.exit(runtime.ensureCli))).toBe(true);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("releases a failed lazy store and allows the next acquisition to retry", () =>
    Effect.gen(function* () {
      const h = yield* setup;
      const runtime = yield* h.build();
      yield* h.fs.makeDirectory(runtime.botsDir, { recursive: true });
      const file = NodePath.join(runtime.botsDir, "bots.sqlite");
      const seed = new NodeSqlite.DatabaseSync(file);
      seed.exec("PRAGMA user_version = 999999");
      seed.close();
      using close = vi.spyOn(NodeSqlite.DatabaseSync.prototype, "close");
      expect(Result.isFailure(yield* Effect.result(runtime.store))).toBe(true);
      expect(close).toHaveBeenCalledTimes(1);
      expect(runtime.existingStore()).toBeNull();
      yield* h.fs.remove(file);
      const store = yield* runtime.store;
      expect(yield* store.listBots()).toEqual([]);
      yield* Scope.close(h.scope, Exit.void);
      expect(close).toHaveBeenCalledTimes(2);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("writes the CLI once across concurrent first requests", () =>
    Effect.gen(function* () {
      const h = yield* setup;
      let calls = 0;
      const runtime = yield* h.build(
        FileSystem.FileSystem.of({
          ...h.fs,
          writeFileString: (file, data, options) =>
            Effect.gen(function* () {
              if (file.endsWith("t3bot.mjs")) calls++;
              return yield* h.fs.writeFileString(file, data, options);
            }),
        }),
      );
      yield* Effect.all([runtime.ensureCli, runtime.ensureCli, runtime.ensureCli], {
        concurrency: "unbounded",
      });
      expect(calls).toBe(1);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("interrupts pending CLI acquisition when its scope closes", () =>
    Effect.gen(function* () {
      const h = yield* setup;
      const started = yield* Deferred.make<void>();
      let released = false;
      const runtime = yield* h.build(
        FileSystem.FileSystem.of({
          ...h.fs,
          writeFileString: () =>
            Deferred.succeed(started, undefined).pipe(
              Effect.andThen(Effect.never),
              Effect.ensuring(
                Effect.sync(() => {
                  released = true;
                }),
              ),
            ),
        }),
      );
      const writer = yield* runtime.ensureCli.pipe(Effect.exit, Effect.forkChild);
      yield* Deferred.await(started);
      yield* Scope.close(h.scope, Exit.void);
      expect(released).toBe(true);
      expect(Exit.isFailure(yield* Fiber.join(writer))).toBe(true);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("releases an existing store when startup indexing fails", () =>
    Effect.gen(function* () {
      const h = yield* setup;
      const seed = yield* BotStore.make(NodePath.join(h.root, "userdata", "bots", "bots.sqlite"));
      yield* seed.close();
      using close = vi.spyOn(NodeSqlite.DatabaseSync.prototype, "close");
      const prepare = NodeSqlite.DatabaseSync.prototype.prepare;
      using _list = vi
        .spyOn(NodeSqlite.DatabaseSync.prototype, "prepare")
        .mockImplementation(function (this: NodeSqlite.DatabaseSync, sql) {
          if (sql === "SELECT * FROM bots ORDER BY sort_index NULLS LAST, created_at") {
            throw new Error("indexing failed");
          }
          return prepare.call(this, sql);
        });
      expect(Exit.isFailure(yield* Effect.exit(h.build()))).toBe(true);
      expect(close).toHaveBeenCalledTimes(1);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("closes a database whose constructor rejects its schema", () =>
    Effect.gen(function* () {
      const h = yield* setup;
      yield* h.fs.makeDirectory(NodePath.join(h.root, "userdata", "bots"), { recursive: true });
      const seed = new NodeSqlite.DatabaseSync(
        NodePath.join(h.root, "userdata", "bots", "bots.sqlite"),
      );
      seed.exec("PRAGMA user_version = 999999");
      seed.close();
      using close = vi.spyOn(NodeSqlite.DatabaseSync.prototype, "close");
      expect(Exit.isFailure(yield* Effect.exit(h.build()))).toBe(true);
      expect(close).toHaveBeenCalledTimes(1);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});
