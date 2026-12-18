// oxlint-disable effecttsgo/node-builtin-import -- Runs the written tool against a stub server.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeHttp from "node:http";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { afterEach, beforeEach, vi } from "vite-plus/test";
import { describe, expect, it } from "@effect/vitest";

const sea = vi.hoisted(() => ({ isSea: vi.fn(() => false) }));
vi.mock("node:sea", () => sea);

import * as BotFiles from "./BotFiles.ts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as NodeServices from "@effect/platform-node/NodeServices";
const writeCli = (botsDir: string, stateDir: string) =>
  Effect.flatMap(BotFiles.BotFiles, (files) => files.writeCli(botsDir, stateDir));

let root: string;
beforeEach(() => {
  root = NodeFS.realpathSync(NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3bot-cli-")));
});
afterEach(() => {
  NodeFS.rmSync(root, { recursive: true, force: true });
  sea.isSea.mockReturnValue(false);
});

describe("writeCli", () => {
  it.live("runs the tool as a subcommand of a single executable", () =>
    Effect.gen(function* () {
      sea.isSea.mockReturnValue(true);
      const botsDir = NodePath.join(root, "bots");
      const cliPath = yield* writeCli(botsDir, root);

      expect(NodeFS.readFileSync(cliPath, "utf8")).toContain(
        `exec ${JSON.stringify(process.execPath)} __bot-tool ${JSON.stringify(botsDir)} ${JSON.stringify(root)} "$@"`,
      );
      expect(NodeFS.existsSync(NodePath.join(botsDir, "bin", "t3bot.mjs"))).toBe(false);
    }).pipe(Effect.provide(BotFiles.layer.pipe(Layer.provideMerge(NodeServices.layer)))),
  );

  it.live("shows standalone help without a bot token or server", () =>
    Effect.gen(function* () {
      const cliPath = yield* writeCli(NodePath.join(root, "bots"), root);
      for (const args of [
        ["--help"],
        ["-h"],
        ["help"],
        ["--bot=", "--help"],
        ["--bot", "", "-h"],
      ]) {
        const stdout = yield* Effect.promise(
          () =>
            new Promise<string>((resolve, reject) =>
              NodeChildProcess.execFile(cliPath, args, (error, output) =>
                error ? reject(error) : resolve(output),
              ),
            ),
        );
        expect(stdout).toContain("t3bot --bot <id> <command>");
        expect(stdout).toContain("t3bot --bot <id> --help");
      }
    }).pipe(Effect.provide(BotFiles.layer.pipe(Layer.provideMerge(NodeServices.layer)))),
  );

  it.live("runs the written script with Node otherwise", () =>
    Effect.gen(function* () {
      const botsDir = NodePath.join(root, "bots");
      NodeFS.mkdirSync(NodePath.join(botsDir, "b1"), { recursive: true });
      NodeFS.writeFileSync(NodePath.join(botsDir, "b1", "token"), "secret\n");
      const requests: Array<{ auth: string | undefined; body: string }> = [];
      const server = NodeHttp.createServer((req, res) => {
        let body = "";
        req.on("data", (chunk) => (body += chunk));
        req.on("end", () => {
          requests.push({ auth: req.headers.authorization, body });
          res.setHeader("content-type", "application/json");
          res.end(JSON.stringify({ output: "done" }));
        });
      });
      yield* Effect.promise(
        () => new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve)),
      );
      const { port } = server.address() as { port: number };
      NodeFS.writeFileSync(
        NodePath.join(root, "server-runtime.json"),
        JSON.stringify({ origin: `http://127.0.0.1:${port}` }),
      );

      const cliPath = yield* writeCli(botsDir, root);
      expect(NodeFS.readFileSync(cliPath, "utf8")).toContain(
        `ELECTRON_RUN_AS_NODE=1 exec ${JSON.stringify(process.execPath)} ${JSON.stringify(
          NodePath.join(botsDir, "bin", "t3bot.mjs"),
        )} "$@"`,
      );
      const output = yield* Effect.promise(() =>
        new Promise<string>((resolve, reject) =>
          NodeChildProcess.execFile(cliPath, ["--bot", "b1", "status"], (error, stdout) =>
            error ? reject(error) : resolve(stdout),
          ),
        ).finally(() => server.close()),
      );

      expect(output).toBe("done\n");
      expect(requests).toEqual([
        {
          auth: "Bearer secret",
          body: JSON.stringify({ bot: "b1", argv: ["status"], stdin: "" }),
        },
      ]);
    }).pipe(Effect.provide(BotFiles.layer.pipe(Layer.provideMerge(NodeServices.layer)))),
  );

  it.live("reads a prompt file or stdin and resolves paths against the shell's directory", () =>
    Effect.gen(function* () {
      const botsDir = NodePath.join(root, "bots");
      NodeFS.mkdirSync(NodePath.join(botsDir, "b1"), { recursive: true });
      NodeFS.writeFileSync(NodePath.join(botsDir, "b1", "token"), "secret\n");
      const work = NodePath.join(root, "work");
      NodeFS.mkdirSync(work);
      const prompt = "Rename `FooView` to `BarView`; keep $(pwd).\n";
      NodeFS.writeFileSync(NodePath.join(work, "prompt.md"), prompt);
      const bodies: unknown[] = [];
      const server = NodeHttp.createServer((req, res) => {
        let body = "";
        req.on("data", (chunk) => (body += chunk));
        req.on("end", () => {
          bodies.push(JSON.parse(body));
          res.setHeader("content-type", "application/json");
          res.end(JSON.stringify({ output: "ok" }));
        });
      });
      yield* Effect.promise(
        () => new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve)),
      );
      const { port } = server.address() as { port: number };
      NodeFS.writeFileSync(
        NodePath.join(root, "server-runtime.json"),
        JSON.stringify({ origin: `http://127.0.0.1:${port}` }),
      );
      const cliPath = yield* writeCli(botsDir, root);
      const run = (args: ReadonlyArray<string>, input?: string) =>
        Effect.promise(
          () =>
            new Promise<{ code: number | null; stderr: string }>((resolve) => {
              const child = NodeChildProcess.execFile(
                cliPath,
                ["--bot", "b1", ...args],
                { cwd: work },
                (error, _stdout, stderr) =>
                  resolve({ code: error === null ? 0 : (error.code as number), stderr }),
              );
              child.stdin!.end(input ?? "");
            }),
        );

      yield* run([
        "thread",
        "send",
        "--attach",
        "shot.png",
        "--attach=/abs/a.txt",
        "t1",
        "--prompt-file",
        "prompt.md",
      ]);
      yield* run(["thread", "start", "--project=Repo", "-"], prompt);
      yield* run(["thread", "send", "t1", "--", "--attach", "x"]);
      const twice = yield* run(["thread", "send", "t1", "-", "--prompt-file", "prompt.md"]);
      const missing = yield* run(["thread", "send", "t1", "--prompt-file=nope.md"]);
      const page = "<p>你好</p>";
      NodeFS.writeFileSync(NodePath.join(work, "page.html"), page);
      expect((yield* run(["render", "--title", "Map", "--file", "page.html"])).code).toBe(0);
      expect((yield* run(["render", "--title", "Map", "-"], page)).code).toBe(0);
      const oversized = yield* run(["render", "--title", "Map", "-"], "你".repeat(170_667));
      expect(oversized).toMatchObject({
        code: 1,
        stderr: expect.stringContaining("512,000 UTF-8 bytes"),
      });
      const largeFile = NodePath.join(work, "large.html");
      NodeFS.writeFileSync(largeFile, "");
      NodeFS.truncateSync(largeFile, 64 * 1024 * 1024);
      expect(yield* run(["render", "--title", "Map", "--file", "large.html"])).toMatchObject({
        code: 1,
        stderr: expect.stringContaining("512,000 UTF-8 bytes"),
      });
      server.close();

      expect(bodies).toEqual([
        {
          bot: "b1",
          argv: ["thread", "send", `--attach=${work}/shot.png`, "--attach=/abs/a.txt", "t1", "-"],
          stdin: prompt,
        },
        { bot: "b1", argv: ["thread", "start", "--project=Repo", "-"], stdin: prompt },
        { bot: "b1", argv: ["thread", "send", "t1", "--", "--attach", "x"], stdin: "" },
        ...Array.from({ length: 2 }, () => ({
          bot: "b1",
          argv: ["render", "--title", "Map", "-"],
          stdin: Buffer.from(page).toString("base64"),
          stdinEncoding: "base64",
        })),
      ]);
      expect(twice.code).toBe(1);
      expect(twice.stderr).toContain("give the text once");
      expect(missing.code).toBe(1);
      expect(missing.stderr).toContain(`cannot read ${work}/nope.md`);
    }).pipe(Effect.provide(BotFiles.layer.pipe(Layer.provideMerge(NodeServices.layer)))),
  );
});
