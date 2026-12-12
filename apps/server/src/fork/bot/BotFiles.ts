// oxlint-disable-next-line effecttsgo/node-builtin-import -- Tokens retain their existing 32-byte hex encoding.
import * as NodeCrypto from "node:crypto";

import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as PlatformError from "effect/PlatformError";

import { makeBotMemory } from "./BotMemory.ts";
import { cliFiles } from "./cli.ts";

export interface Skill {
  readonly name: string;
  readonly description: string;
  readonly bytes: number;
  readonly shared: boolean;
  readonly folder: string;
  readonly path: string;
}
export class BotFiles extends Context.Service<
  BotFiles,
  {
    readonly memory: Effect.Success<typeof makeBotMemory>;
    readonly renameInstructions: (
      botsDir: string,
      botId: string,
    ) => Effect.Effect<void, PlatformError.PlatformError>;
    readonly workspacePath: (botsDir: string, botId: string) => string;
    readonly ownSkillsPath: (botsDir: string, botId: string) => string;
    readonly sharedSkillsPath: (botsDir: string) => string;
    readonly writeCli: (
      botsDir: string,
      stateDir: string,
    ) => Effect.Effect<string, PlatformError.PlatformError>;
    readonly ensureWorkspace: (
      botsDir: string,
      botId: string,
    ) => Effect.Effect<void, PlatformError.PlatformError>;
    readonly writeToken: (
      botsDir: string,
      botId: string,
    ) => Effect.Effect<void, PlatformError.PlatformError>;
    readonly readToken: (botsDir: string, botId: string) => Effect.Effect<string | null>;
    readonly readInstructions: (botsDir: string, botId: string) => Effect.Effect<string>;
    readonly writeInstructions: (
      botsDir: string,
      botId: string,
      instructions: string,
    ) => Effect.Effect<void, PlatformError.PlatformError>;
    readonly removeBot: (
      botsDir: string,
      botId: string,
    ) => Effect.Effect<void, PlatformError.PlatformError>;
    readonly listSkills: (
      botsDir: string,
      botId: string,
      all?: boolean,
    ) => Effect.Effect<ReadonlyArray<Skill>>;
  }
>()("t3/fork/bot/BotFiles") {}

const parseSkillFrontmatter = (text: string) => {
  const block = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text)?.[1] ?? "";
  const field = (key: string) =>
    new RegExp(`^${key}:\\s*(.*)$`, "m")
      .exec(block)?.[1]
      ?.trim()
      .replace(/^(["'])(.*)\1$/, "$2") ?? "";
  return { name: field("name"), description: field("description") };
};

const make = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const workspacePath = (dir: string, id: string) => path.join(dir, id, "workspace");
  const memory = yield* makeBotMemory;
  const ownSkillsPath = (dir: string, id: string) => path.join(workspacePath(dir, id), "skills");
  const sharedSkillsPath = (dir: string) => path.join(dir, "skills");
  const readText = (file: string) => fs.readFileString(file).pipe(Effect.orElseSucceed(() => null));
  const listIn = Effect.fn("BotFiles.listSkillsIn")(function* (dir: string, shared: boolean) {
    const entries = yield* fs.readDirectoryEntries(dir).pipe(Effect.orElseSucceed(() => []));
    const skills = yield* Effect.forEach(
      entries.filter((entry) => entry.type === "Directory" && !entry.name.startsWith(".")),
      (entry) =>
        Effect.gen(function* () {
          const file = path.join(dir, entry.name, "SKILL.md");
          const text = yield* readText(file);
          if (text === null) return null;
          const meta = parseSkillFrontmatter(text);
          return {
            name: meta.name || entry.name,
            description: meta.description.slice(0, 300),
            bytes: Buffer.byteLength(text),
            shared,
            folder: entry.name,
            path: file,
          };
        }),
      { concurrency: "unbounded" },
    );
    return skills.filter((skill) => skill !== null);
  });
  return BotFiles.of({
    workspacePath,
    memory,
    ownSkillsPath,
    sharedSkillsPath,
    writeCli: Effect.fn("BotFiles.writeCli")(function* (botsDir, stateDir) {
      const binDir = path.join(botsDir, "bin");
      yield* fs.makeDirectory(binDir, { recursive: true });
      for (const file of cliFiles(botsDir, stateDir, path.join(binDir, "t3bot.mjs"))) {
        yield* fs.writeFileString(
          path.join(binDir, file.name),
          file.content,
          file.mode === undefined ? undefined : { mode: file.mode },
        );
      }
      return path.join(binDir, "t3bot");
    }),
    ensureWorkspace: Effect.fn("BotFiles.ensureWorkspace")(function* (dir, id) {
      for (const folder of [
        memory.memoryPath(dir, id),
        ownSkillsPath(dir, id),
        sharedSkillsPath(dir),
      ])
        yield* fs.makeDirectory(folder, { recursive: true });
    }),
    writeToken: Effect.fn("BotFiles.writeToken")((dir, id) =>
      Effect.suspend(() =>
        fs.writeFileString(
          path.join(dir, id, "token"),
          NodeCrypto.randomBytes(32).toString("hex"),
          { mode: 0o600, flag: "wx" },
        ),
      ).pipe(
        Effect.catchIf(
          (error) => error.reason._tag === "AlreadyExists",
          () => Effect.void,
        ),
      ),
    ),
    readToken: Effect.fn("BotFiles.readToken")((dir, id) =>
      readText(path.join(dir, id, "token")).pipe(Effect.map((text) => text?.trim() ?? null)),
    ),
    renameInstructions: Effect.fn("BotFiles.renameInstructions")(function* (dir, id) {
      const old = path.join(dir, id, "role.md");
      const target = path.join(dir, id, "instructions.md");
      const present = (file: string) =>
        fs.lstat(file).pipe(
          Effect.as(true),
          Effect.catchIf(
            (error) => error.reason._tag === "NotFound",
            () => Effect.succeed(false),
          ),
        );
      if ((yield* present(old)) && !(yield* present(target))) yield* fs.rename(old, target);
    }),
    readInstructions: Effect.fn("BotFiles.readInstructions")((dir, id) =>
      readText(path.join(dir, id, "instructions.md")).pipe(Effect.map((text) => text ?? "")),
    ),
    writeInstructions: Effect.fn("BotFiles.writeInstructions")((dir, id, instructions) =>
      memory.writeAtomic(path.join(dir, id, "instructions.md"), instructions),
    ),
    removeBot: Effect.fn("BotFiles.removeBot")((dir, id) =>
      fs.remove(path.join(dir, id), { recursive: true, force: true }),
    ),
    listSkills: Effect.fn("BotFiles.listSkills")(function* (dir, id, all = false) {
      const own = yield* listIn(ownSkillsPath(dir, id), false);
      const names = new Set(own.map((skill) => skill.name));
      const shared = yield* listIn(sharedSkillsPath(dir), true);
      const sorted = [...own, ...shared.filter((skill) => all || !names.has(skill.name))].toSorted(
        (left, right) =>
          Number(left.shared) - Number(right.shared) || left.name.localeCompare(right.name),
      );
      return all ? sorted : sorted.slice(0, 40);
    }),
  });
});

export const layer = Layer.effect(BotFiles, make);
