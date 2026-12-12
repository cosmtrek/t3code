// oxlint-disable effecttsgo/node-builtin-import -- Temporary native files verify token flags and symlink containment.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as FileSystem from "effect/FileSystem";
import * as BotFiles from "./BotFiles.ts";

it.effect("keeps exclusive owner-only tokens and confines memory and skill links", () =>
  Effect.gen(function* () {
    const files = yield* BotFiles.BotFiles;
    const fs = yield* FileSystem.FileSystem;
    const root = yield* Effect.promise(() =>
      NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "bot-files-")),
    );
    yield* Effect.addFinalizer(() =>
      fs.remove(root, { recursive: true, force: true }).pipe(Effect.orDie),
    );
    yield* files.ensureWorkspace(root, "b1");
    yield* Effect.all([files.writeToken(root, "b1"), files.writeToken(root, "b1")], {
      concurrency: "unbounded",
    });
    const token = yield* files.readToken(root, "b1");
    expect(token).toMatch(/^[a-f0-9]{64}$/);
    expect((yield* fs.stat(NodePath.join(root, "b1", "token"))).mode & 0o777).toBe(0o600);
    yield* files.writeToken(root, "b1");
    expect(yield* files.readToken(root, "b1")).toBe(token);
    const memory = files.memory.memoryPath(root, "b1");
    const skills = files.ownSkillsPath(root, "b1");
    yield* fs.writeFileString(NodePath.join(root, "secret"), "outside");
    yield* fs.writeFileString(NodePath.join(memory, "ok.md"), "inside");
    yield* Effect.promise(async () => {
      await NodeFSP.symlink(NodePath.join(root, "secret"), NodePath.join(memory, "escape.md"));
      await NodeFSP.symlink(NodePath.join(memory, "ok.md"), NodePath.join(memory, "inside.md"));
      await NodeFSP.symlink(root, NodePath.join(skills, "escape"));
      await NodeFSP.writeFile(NodePath.join(root, "SKILL.md"), "outside skill");
    });
    expect(yield* files.memory.readFile(memory, "escape.md", false)).toBeNull();
    expect(yield* files.memory.readFile(memory, "inside.md", false)).toBe("inside");
    expect(yield* files.memory.readFile(skills, "escape", true)).toBeNull();
    expect((yield* files.memory.listEntries(root, "b1")).map((entry) => entry.file)).toEqual([
      "ok.md",
    ]);
    expect(yield* files.memory.readFile(memory, "../secret")).toBeNull();
    expect(yield* files.memory.readFile(memory, ".hidden")).toBeNull();
    expect(yield* files.listSkills(root, "b1")).toEqual([]);
  }).pipe(
    Effect.scoped,
    Effect.provide(BotFiles.layer.pipe(Layer.provideMerge(NodeServices.layer))),
  ),
);

it.effect(
  "indexes every worker reference, including a shared skill shadowed in the workspace",
  () =>
    Effect.gen(function* () {
      const files = yield* BotFiles.BotFiles;
      const fs = yield* FileSystem.FileSystem;
      const root = yield* fs.makeTempDirectoryScoped({ prefix: "bot-references-" });
      const botId = "b1";
      yield* files.ensureWorkspace(root, botId);

      for (let index = 0; index < 40; index += 1) {
        const dir = NodePath.join(files.ownSkillsPath(root, botId), `skill-${index}`);
        yield* fs.makeDirectory(dir);
        yield* fs.writeFileString(NodePath.join(dir, "SKILL.md"), "Own skill");
      }
      const shared = NodePath.join(files.sharedSkillsPath(root), "skill-0");
      yield* fs.makeDirectory(shared);
      yield* fs.writeFileString(NodePath.join(shared, "SKILL.md"), "Shared skill");

      expect(yield* files.listSkills(root, botId)).toHaveLength(40);
      const skills = yield* files.listSkills(root, botId, true);
      expect(skills).toHaveLength(41);
      expect(
        skills.filter((skill) => skill.name === "skill-0").map((skill) => skill.shared),
      ).toEqual([false, true]);
      expect(skills.at(-1)).toMatchObject({ path: NodePath.join(shared, "SKILL.md"), bytes: 12 });
    }).pipe(Effect.provide(BotFiles.layer.pipe(Layer.provideMerge(NodeServices.layer)))),
);

it.effect("groups memory entries, escapes relative links, and caps the index in UTF-8 bytes", () =>
  Effect.gen(function* () {
    const files = yield* BotFiles.BotFiles;
    const fs = yield* FileSystem.FileSystem;
    const root = yield* fs.makeTempDirectoryScoped({ prefix: "bot-index-" });
    const bot = "prefs";
    yield* files.ensureWorkspace(root, bot);
    const path = files.memory.memoryPath(root, bot);
    const put = (name: string, content: string) =>
      fs.writeFileString(NodePath.join(path, name), content);
    yield* put(
      "a (draft).md",
      '---\nname: "Ada [team]"\ndescription: "Uses CI"\nmetadata:\n  type: user\n---\nOnly the file contains this.',
    );
    yield* put(
      "feedback.md",
      "---\nname: Review\ndescription: Uses tests\nmetadata:\n  type: feedback\n---\n",
    );
    yield* put(
      "project.md",
      "---\nname: CI\ndescription: Build jobs\nmetadata:\n  type: project\n---\n",
    );
    yield* put(
      "reference.md",
      "---\nname: Manual\ndescription: Read me\nmetadata:\n  type: reference\n---\n",
    );
    yield* put("missing.md", "No frontmatter");
    yield* put(
      "invalid.md",
      "---\nname: Invalid\ndescription: Unknown type\nmetadata:\n  type: broken\n---\n",
    );
    yield* put("image.png", "Unindexed");
    const index = () => fs.readFileString(NodePath.join(path, "MEMORY.md"));
    yield* files.memory.writeIndex(root, bot);
    const first = yield* index();
    expect(first.match(/^## .+$/gm)).toEqual([
      "## User",
      "## Feedback",
      "## Project",
      "## Reference",
      "## Other",
    ]);
    expect(first).toContain("- [Ada \\[team\\]](a%20%28draft%29.md) — Uses CI");
    expect(first).toContain("- [missing](missing.md)");
    expect(first).toContain("- [Invalid](invalid.md) — Unknown type");
    expect(first).not.toContain("image.png");
    expect(first).not.toContain("Only the file contains this.");
    for (let index = 0; index < 36; index++) {
      yield* put(
        `z-${index}.md`,
        `---\nname: Item ${index}\ndescription: ${"界".repeat(120)}\nmetadata:\n  type: other\n---\n`,
      );
    }
    yield* files.memory.writeIndex(root, bot);
    const full = yield* index();
    expect(Buffer.byteLength(full)).toBeGreaterThan(4096);
    expect(Buffer.byteLength(full)).toBeLessThanOrEqual(12 * 1024);
    expect(full).toContain("- [Item 0](z-0.md)");
    expect(full.trimEnd().split("\n").at(-1)).toBe(
      "More files are available in the memory directory.",
    );
  }).pipe(Effect.provide(BotFiles.layer.pipe(Layer.provideMerge(NodeServices.layer)))),
);
