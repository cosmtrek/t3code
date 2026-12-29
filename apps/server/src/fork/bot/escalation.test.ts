import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import { ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ChatAttachmentId, type ChatAttachment } from "@t3tools/contracts/chatAttachment";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PlatformError from "effect/PlatformError";

import { extractedTextPath } from "../../attachmentPaths.ts";
import { createAttachmentId, resolveAttachmentPath } from "../../attachmentStore.ts";
import * as ServerConfig from "../../config.ts";
import { OrchestratorProjectionError } from "../../orchestration-v2/Orchestrator.ts";
import * as ThreadLaunch from "../../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagement from "../../orchestration-v2/ThreadManagementService.ts";
import * as Project from "../../project/ProjectService.ts";
import * as DocumentText from "../../provider/DocumentText.ts";
import * as ProviderRegistry from "../../provider/ProviderRegistry.ts";
import * as ServerSettings from "../../serverSettings.ts";
import * as BotFiles from "./BotFiles.ts";
import * as Runtime from "./BotRuntime.ts";
import { BotRuntime } from "./BotRuntime.ts";
import { continueInThread, continueOptions } from "./escalation.ts";

const botId = "bot";
const projectId = ProjectId.make("project");
const workProjectId = ProjectId.make("work-project");
const workerProjectId = ProjectId.make("worker-project");
const modelSelection = { instanceId: ProviderInstanceId.make("codex"), model: "test" };
const at = "2026-12-30T00:00:00.000Z";
const base = { botId, projectId, messageId: "report", modelSelection };

const fixture = Effect.fn("ForkBotEscalationTest.fixture")(function* (
  outcome: "success" | "rejected" | "absent" | "committed" | "unknown" = "success",
) {
  const fs = yield* FileSystem.FileSystem;
  const dir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-bot-escalation-" });
  const context = yield* Layer.build(
    Runtime.layer.pipe(
      Layer.provide(BotFiles.layer),
      Layer.provideMerge(ServerConfig.layerTest(dir, dir)),
    ),
  );
  const runtime = Context.get(context, BotRuntime);
  const { attachmentsDir } = Context.get(context, ServerConfig.ServerConfig);
  const store = yield* runtime.store;
  const published: string[] = [];
  const ownedThreads = runtime.ownedThreads;
  yield* Effect.acquireRelease(
    Effect.sync(() =>
      runtime.subscribe((event) => {
        published.push(event.botId);
      }),
    ),
    (unsubscribe) => Effect.sync(unsubscribe),
  );
  const launches: ThreadLaunch.ThreadLaunchInput[] = [];
  const attachments: Array<ReadonlyArray<ChatAttachment>> = [];
  const model = { id: botId, name: "Watch Bot", modelSelection, createdAt: at };
  yield* store.createBot(model, "auto");
  yield* store.createBot({ ...model, id: "other" }, "auto");

  const file: ChatAttachment = {
    id: ChatAttachmentId.make(createAttachmentId("bot-work", ".txt")!),
    type: "file",
    mimeType: "text/plain",
    name: "ordinary.txt",
    sizeBytes: 3,
  };
  const renderId = createAttachmentId("bot-work", ".html")!;
  yield* fs.writeFileString(resolveAttachmentPath({ attachmentsDir, attachment: file })!, "abc");
  yield* store.addChat({
    botId,
    id: "earlier",
    role: "user",
    text: "Earlier context",
    createdAt: at,
    turnRunId: "earlier-turn",
  });
  yield* store.addChat({
    botId,
    id: "pending",
    role: "user",
    text: "Pending context",
    createdAt: at,
  });
  yield* store.addChat({
    botId,
    id: "firing",
    role: "event",
    text: 'Routine "Daily digest" triggered',
    event: { kind: "routine" },
    createdAt: at,
  });
  const renderAsFile: ChatAttachment = {
    ...file,
    id: ChatAttachmentId.make(renderId),
    name: "render.html",
    mimeType: "text/html",
  };
  yield* fs.writeFileString(
    resolveAttachmentPath({ attachmentsDir, attachment: renderAsFile })!,
    "abc",
  );
  yield* store.addChat({
    botId,
    id: "report",
    role: "bot",
    text: "Daily results",
    routineMessageId: "firing",
    createdAt: at,
    attachments: [file, renderAsFile],
    renders: [{ attachmentId: renderId, title: "Private render body", height: 100 }],
  });
  yield* store.addChat({
    botId,
    id: "later",
    role: "bot",
    text: "Later context",
    createdAt: at,
  });
  yield* store.addMemoryInput(botId, "worker", "Private memory content", "memory");

  const layer = Layer.mergeAll(
    Layer.succeedContext(context),
    Layer.succeed(Project.ProjectService, {
      listShells: () =>
        Effect.succeed(
          [projectId, workProjectId, workerProjectId].map((id) => ({
            id,
            title: "Project",
            workspaceRoot: dir,
            defaultModelSelection: null,
            scripts: [],
            createdAt: at,
            updatedAt: at,
          })),
        ),
    } satisfies Pick<
      Project.ProjectService["Service"],
      "listShells"
    > as unknown as Project.ProjectService["Service"]),
    ServerSettings.layerTest(),
    ProviderRegistry.layerEmpty,
    Layer.succeed(DocumentText.DocumentText, { ensure: () => Effect.undefined }),
    Layer.succeed(ThreadManagement.ThreadManagementService, {
      getThreadShell: (id) => {
        if (outcome === "unknown") {
          return Effect.fail(
            new OrchestratorProjectionError({ threadId: id, cause: "read failed" }),
          );
        }
        return Effect.succeed(outcome === "committed" ? ({ id } as never) : null);
      },
    } satisfies Pick<
      ThreadManagement.ThreadManagementService["Service"],
      "getThreadShell"
    > as unknown as ThreadManagement.ThreadManagementService["Service"]),
    Layer.succeed(ThreadLaunch.ThreadLaunchService, {
      launch: Effect.fn("Test.launch")(function* (input) {
        launches.push(input);
        const threadId = input.threadId!;
        const thread = yield* store.getThread(threadId).pipe(Effect.orDie);
        const permit = yield* runtime.turnLock.withPermitsIfAvailable(1)(Effect.void);
        if (threadId.startsWith("fork-bot_")) {
          expect(Option.isNone(permit)).toBe(true);
          expect(thread).toMatchObject({ botId, follow: "attention" });
          expect(ownedThreads.get(threadId)).toBe(botId);
        } else {
          expect(Option.isSome(permit)).toBe(true);
          expect(thread).toBeNull();
        }
        if (outcome !== "success") {
          const claimed = input.initialMessage?.attachments[0];
          expect(claimed).toBeDefined();
          const path = resolveAttachmentPath({ attachmentsDir, attachment: claimed! })!;
          expect(yield* fs.exists(path).pipe(Effect.orDie)).toBe(true);
          yield* fs.writeFileString(extractedTextPath(path), "extracted text").pipe(Effect.orDie);
        }
        if (outcome === "rejected") {
          return yield* new ThreadManagement.ThreadManagementProviderInstanceDisabledError({
            projectId,
            instanceId: modelSelection.instanceId,
          });
        }
        if (outcome !== "success") {
          return yield* new ThreadLaunch.ThreadLaunchError({
            operation: "create-thread",
            commandId: input.commandId,
            projectId,
            threadId,
            cause: new OrchestratorProjectionError({ threadId, cause: "projection failed" }),
          });
        }
        const files = input.initialMessage?.attachments ?? [];
        attachments.push(files);
        for (const attachment of files) {
          expect(
            yield* fs
              .readFileString(resolveAttachmentPath({ attachmentsDir, attachment })!)
              .pipe(Effect.orDie),
          ).toBe("abc");
        }
        return {
          threadId,
          projection: { messages: [{ attachments: files }] } as never,
          resumed: false,
        };
      }),
    } satisfies Pick<
      ThreadLaunch.ThreadLaunchService["Service"],
      "launch"
    > as unknown as ThreadLaunch.ThreadLaunchService["Service"]),
  );
  return { layer, store, published, ownedThreads, launches, attachments, attachmentsDir };
});

describe("continue in thread", () => {
  it.effect(
    "launches a Bot-owned report with bounded context and verified attachments, or a standalone recent conversation",
    () =>
      Effect.gen(function* () {
        const { layer, store, published, launches, attachments } = yield* fixture();
        const options = yield* continueOptions(
          new URLSearchParams({ botId, messageId: "report" }),
        ).pipe(Effect.provide(layer));
        expect(options.defaultProjectId).toBe(projectId);
        const owned = yield* continueInThread({ ...base, note: "   " }).pipe(Effect.provide(layer));
        const worker = yield* store.getThread(owned.threadId);
        expect(worker?.itemId).not.toBeNull();
        expect(yield* store.listItems(botId)).toMatchObject([
          { id: worker?.itemId, title: "Daily digest", status: "open" },
        ]);
        expect(published).toEqual([botId]);
        expect(yield* store.getTurn(botId)).toBeNull();
        expect((yield* store.getBot(botId))?.workThreadId).toBeNull();
        expect(launches[0]).toMatchObject({ createdBy: "user", creationSource: "server" });
        const first = launches[0]?.initialMessage?.text;
        expect(first).toContain("two or three concrete directions");
        expect(first).toContain("> Daily results");
        for (const omitted of [
          "Earlier context",
          "Pending context",
          "Private render body",
          "Private memory content",
        ]) {
          expect(first).not.toContain(omitted);
        }
        expect(attachments[0]).toHaveLength(1);
        expect(attachments[0]).toMatchObject([{ name: "ordinary.txt" }]);

        const standalone = yield* continueInThread({
          ...base,
          scope: "recent",
          ownership: "standalone",
          note: "Recover the missing result.",
        }).pipe(Effect.provide(layer));
        expect(standalone.threadId).not.toMatch(/^fork-bot_/);
        expect(yield* store.getThread(standalone.threadId)).toBeNull();
        const second = launches[1]?.initialMessage?.text;
        expect(second).toContain("Recover the missing result.");
        expect(second).toContain("> Earlier context");
        expect(second).not.toContain("Pending context");
        expect(second).not.toContain("Later context");
      }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "quotes only the firing reports and prioritizes the selected report's attachments",
    () =>
      Effect.gen(function* () {
        const { layer, store, launches, attachments, attachmentsDir } = yield* fixture();
        const fs = yield* FileSystem.FileSystem;
        const attachment: ChatAttachment = {
          id: ChatAttachmentId.make(createAttachmentId("sibling-worker", ".txt")!),
          type: "file",
          mimeType: "text/plain",
          name: "sibling.txt",
          sizeBytes: 3,
        };
        yield* fs.writeFileString(resolveAttachmentPath({ attachmentsDir, attachment })!, "abc");
        for (const row of [
          { botId, id: "third", role: "bot", text: "Third report", attachments: [attachment] },
          { botId, id: "user-report", role: "user", text: "User row", turnRunId: "turn" },
          { botId: "other", id: "foreign-report", role: "bot", text: "Foreign report" },
          { botId, id: "quiet", role: "event", text: "System marker" },
          { botId, id: "fourth", role: "bot", text: "Fourth report" },
        ] as const) {
          yield* store.addChat({ ...row, createdAt: at, routineMessageId: "firing" });
        }
        const note = "  Inspect   these\nresults and prioritize the follow-up work for tomorrow  ";
        yield* continueInThread({ ...base, note }).pipe(Effect.provide(layer));
        const launch = launches[0]!;
        const title = note.trim().replace(/\s+/g, " ").slice(0, 48);
        expect(launch.title).toBe(title);
        expect(yield* store.listItems(botId)).toMatchObject([{ title }]);
        expect(launch.initialMessage?.text.split("Quoted Bot chat\n\n")[1]).toBe(
          "Bot:\n> Daily results\n\nBot:\n> Third report\n\nBot:\n> Fourth report",
        );
        expect(attachments[0]).toMatchObject([{ name: "ordinary.txt" }, { name: "sibling.txt" }]);
      }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("preserves long digest items and marks individual and aggregate truncation", () =>
    Effect.gen(function* () {
      const { layer, store, launches } = yield* fixture();
      const digest = Array.from(
        { length: 5 },
        (_, index) => `Digest item ${index + 1}: ${"x".repeat(2_100)}`,
      ).join("\n");
      yield* store.addChat({
        botId,
        id: "digest",
        role: "bot",
        text: digest,
        createdAt: at,
        routineMessageId: "firing",
      });
      yield* continueInThread(base).pipe(Effect.provide(layer));
      expect(launches[0]?.initialMessage?.text).toContain(`> ${digest.split("\n").at(-1)}`);
      expect(launches[0]?.initialMessage?.text).not.toContain("[…truncated]");

      for (const [index, character] of ["a", "b", "c"].entries()) {
        yield* store.addChat({
          botId,
          id: `overflow-${index}`,
          role: "bot",
          createdAt: at,
          routineMessageId: "firing",
          text: character.repeat(12_001) + "discarded tail",
        });
      }
      yield* continueInThread({ ...base, scope: "message" }).pipe(Effect.provide(layer));
      const quoted = launches[1]?.initialMessage?.text.split("Quoted Bot chat\n\n")[1] ?? "";
      expect(quoted).toContain(`> ${"a".repeat(12_000)}\n[…truncated]`);
      expect(quoted).not.toContain("discarded tail");
      expect(quoted).toHaveLength(24_000);
      expect(quoted.endsWith("\n[…truncated]")).toBe(true);

      yield* continueInThread({ ...base, messageId: "overflow-2" }).pipe(Effect.provide(layer));
      const withLastSelected =
        launches[2]?.initialMessage?.text.split("Quoted Bot chat\n\n")[1] ?? "";
      expect(withLastSelected).toHaveLength(24_000);
      expect(withLastSelected).toContain("> Digest item 1");
      expect(withLastSelected.endsWith(`Bot:\n> ${"c".repeat(12_000)}\n[…truncated]`)).toBe(true);
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "prefers the latest managed worker in an active project before falling back to the Bot project",
    () =>
      Effect.gen(function* () {
        const { layer, store } = yield* fixture();
        const options = () =>
          continueOptions(new URLSearchParams({ botId, messageId: "report" })).pipe(
            Effect.provide(layer),
          );
        yield* store.setWorkThread(botId, "work-thread", workProjectId);
        expect((yield* options()).defaultProjectId).toBe(workProjectId);
        for (const [threadId, project] of [
          ["older-worker", projectId],
          ["latest-active-worker", workerProjectId],
          ["latest-inactive-worker", "inactive-project"],
        ] as const) {
          yield* store.addThread({
            botId,
            threadId,
            projectId: project,
            itemId: null,
            follow: "attention",
            createdAt: at,
          });
        }
        expect((yield* options()).defaultProjectId).toBe(workerProjectId);
      }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("rejects pending, system, missing, and foreign messages before launching", () =>
    Effect.gen(function* () {
      const { layer, launches } = yield* fixture();
      for (const [input, code] of [
        [{ messageId: "pending" }, "bad_request"],
        [{ messageId: "firing" }, "bad_request"],
        [{ messageId: "absent" }, "not_found"],
        [{ botId: "other" }, "not_found"],
      ] as const) {
        expect(
          yield* continueInThread({ ...base, ...input }).pipe(Effect.provide(layer), Effect.flip),
        ).toMatchObject({ code });
      }
      expect(launches).toEqual([]);
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("clears registration and partial uploads when attachment staging fails", () =>
    Effect.gen(function* () {
      const { layer, store, ownedThreads, launches, attachmentsDir } = yield* fixture();
      const fs = yield* FileSystem.FileSystem;
      const originalFiles = (yield* fs.readDirectory(attachmentsDir)).toSorted();
      const failure = PlatformError.systemError({
        _tag: "PermissionDenied",
        module: "FileSystem",
        method: "copyFile",
      });
      const error = yield* continueInThread(base).pipe(
        Effect.provide(layer),
        Effect.provideService(FileSystem.FileSystem, {
          ...fs,
          copyFile: (from, to) => fs.copyFile(from, to).pipe(Effect.andThen(Effect.fail(failure))),
        }),
        Effect.flip,
      );
      expect(error).toMatchObject({ stage: "stage-attachment" });
      expect(launches).toEqual([]);
      expect(ownedThreads.size).toBe(0);
      expect(yield* store.listThreads(botId)).toEqual([]);
      expect(yield* store.listItems(botId)).toEqual([]);
      expect((yield* fs.readDirectory(attachmentsDir)).toSorted()).toEqual(originalFiles);
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect.each(["rejected", "absent", "committed", "unknown"] as const)(
    "only removes ownership and claimed files when non-commit is confirmed (%s)",
    (outcome) =>
      Effect.gen(function* () {
        const { layer, store, published, ownedThreads, launches, attachmentsDir } =
          yield* fixture(outcome);
        const fs = yield* FileSystem.FileSystem;
        const originalFiles = yield* fs.readDirectory(attachmentsDir);
        expect(
          yield* continueInThread(base).pipe(Effect.provide(layer), Effect.flip),
        ).toMatchObject({
          stage: "continue-in-thread",
        });
        const id = ThreadId.make(launches[0]!.threadId!);
        const retained = outcome === "committed" || outcome === "unknown";
        expect((yield* store.getThread(id)) !== null).toBe(retained);
        expect(ownedThreads.has(id)).toBe(retained);
        expect(yield* store.listItems(botId)).toHaveLength(retained ? 1 : 0);
        expect(published).toEqual(retained ? [botId] : []);
        const claimed = launches[0]!.initialMessage!.attachments[0]!;
        const path = resolveAttachmentPath({ attachmentsDir, attachment: claimed })!;
        expect(yield* fs.exists(path)).toBe(retained);
        expect(yield* fs.exists(extractedTextPath(path))).toBe(retained);
        const current = yield* fs.readDirectory(attachmentsDir);
        expect(current).toEqual(expect.arrayContaining(originalFiles));
        expect(current).toHaveLength(originalFiles.length + (retained ? 2 : 0));
      }).pipe(Effect.provide(NodeServices.layer)),
  );
});
