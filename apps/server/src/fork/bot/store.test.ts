import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as NodeSqlite from "node:sqlite";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Scope from "effect/Scope";
import * as Exit from "effect/Exit";
import { vi } from "vite-plus/test";
import { buildPacket } from "./packet.ts";
import * as BotStore from "./store.ts";

const MODEL = { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" };
const AT = "2026-11-01T00:00:00.000Z";
const legacy = `
  CREATE TABLE bots (id TEXT PRIMARY KEY, name TEXT NOT NULL, model_selection TEXT NOT NULL,
    created_at TEXT NOT NULL, work_thread_id TEXT, work_project_id TEXT);
  CREATE TABLE chat (id TEXT PRIMARY KEY, bot_id TEXT NOT NULL, seq INTEGER NOT NULL,
    role TEXT NOT NULL CHECK (role IN ('user', 'bot', 'error')), text TEXT NOT NULL,
    created_at TEXT NOT NULL, turn_run_id TEXT);
  CREATE UNIQUE INDEX chat_by_bot ON chat (bot_id, seq);
  CREATE TABLE turns (bot_id TEXT PRIMARY KEY, run_id TEXT NOT NULL,
    thread_id TEXT NOT NULL, started_at TEXT NOT NULL);
  PRAGMA user_version = 1;
`;

it.effect(
  "treats exact legacy neutral endings like events in both unread counts and summaries",
  () =>
    Effect.gen(function* () {
      const store = yield* BotStore.make(":memory:");
      yield* store.createBot(
        { id: "bot", name: "Bot", modelSelection: MODEL, createdAt: AT },
        "auto",
      );
      yield* store.addChat({
        id: "reply",
        botId: "bot",
        role: "bot",
        text: "Reply",
        createdAt: AT,
      });
      for (const [index, text] of [
        "The turn ended: cancelled.",
        "The turn ended: interrupted.",
        "The turn ended: rolled back.",
      ].entries()) {
        yield* store.addChat({
          id: `old-${index}`,
          botId: "bot",
          role: "error",
          text,
          createdAt: AT,
        });
      }
      expect(yield* store.unseenCount("bot")).toBe(1);
      expect(yield* store.listBotSummaries()).toMatchObject([{ unread: 1, last: { id: "reply" } }]);
      expect((yield* store.recentChat("bot", 10)).at(-1)?.role).toBe("error");
      yield* store.addChat({
        id: "error",
        botId: "bot",
        role: "error",
        text: "The turn ended: interrupted. More information.",
        createdAt: AT,
      });
      expect(yield* store.unseenCount("bot")).toBe(2);
      expect(yield* store.listBotSummaries()).toMatchObject([{ unread: 2, last: { id: "error" } }]);
    }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("rebinds a mixed turn with its original metadata, routine claim, and CLI render", () =>
  Effect.gen(function* () {
    const store = yield* BotStore.make(":memory:");
    yield* store.createBot(
      { id: "bot", name: "Bot", modelSelection: MODEL, createdAt: AT },
      "auto",
    );
    const botId = "bot";
    const user = { id: "user", botId, role: "user", text: "Start.", createdAt: AT } as const;
    const routine = {
      id: "routine",
      botId,
      role: "event",
      text: 'Routine "Check" triggered',
      createdAt: AT,
    } as const;
    yield* store.addChat(user);
    yield* store.enqueue(botId, "Check", true, AT, { chat: routine, routineId: 1 });
    yield* store.enqueue(botId, "Worker result", true, AT, { messageId: routine.id, routineId: 1 });
    const events = yield* store.queued(botId);
    yield* store.startTurn(
      { botId, runId: "a", threadId: "thread", startedAt: AT },
      [user.id],
      events.map((event) => event.id),
    );
    yield* store.markSaid(botId);
    const page = { attachmentId: "page", title: "CLI chart", height: 480 };
    yield* store.registerRenders(botId, "a", [page], AT);
    expect(yield* store.rebindTurnRun(botId, "a", "b")).toBe(true);
    expect(yield* store.rebindTurnRun(botId, "a", "wrong")).toBe(false);
    expect(yield* store.rebindTurnRun(botId, "b", "c")).toBe(true);
    expect(yield* store.getTurn(botId)).toEqual({
      botId,
      runId: "c",
      threadId: "thread",
      startedAt: AT,
      answersUser: true,
      said: true,
    });
    expect((yield* store.recentChat(botId, 10)).map(({ turnRunId }) => turnRunId)).toEqual([
      "c",
      "c",
    ]);
    expect(yield* store.pendingRenders(botId, "a")).toEqual([]);
    expect(yield* store.pendingRenders(botId, "b")).toEqual([]);
    expect(yield* store.pendingRenders(botId, "c")).toEqual([page]);
    expect(yield* store.queued(botId)).toEqual([]);
    expect(yield* store.turnRoutineMessageIdForRoutine(botId, "c", 1)).toBe(routine.id);
    expect(yield* store.endTurn(botId, "c", [], AT, true)).toEqual({
      renders: ["page"],
      dropped: [],
    });
    expect(yield* store.queued(botId)).toEqual([{ ...events[1], wakes: false }]);
    expect((yield* store.recentChat(botId, 10)).map(({ turnRunId }) => turnRunId)).toEqual([
      "c",
      null,
    ]);
    expect(yield* store.getTurn(botId)).toBeNull();
  }).pipe(Effect.provide(NodeServices.layer)),
);

const filePath = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const dir = yield* fs.makeTempDirectoryScoped({ prefix: "bot-store-" });
  return path.join(dir, "nested", "bots.sqlite");
});

const seedLegacy = (file: string) => {
  const db = new NodeSqlite.DatabaseSync(file);
  try {
    db.exec(legacy);
    db.prepare("INSERT INTO bots VALUES (?, ?, ?, ?, ?, ?)").run(
      "old",
      "Old bot",
      JSON.stringify(MODEL),
      AT,
      "work",
      "project",
    );
    db.prepare("INSERT INTO chat VALUES (?, ?, ?, ?, ?, ?, ?)").run(
      "old-message",
      "old",
      1,
      "user",
      "Keep this",
      AT,
      "run",
    );
    db.prepare("INSERT INTO turns VALUES (?, ?, ?, ?)").run("old", "run", "work", AT);
  } finally {
    db.close();
  }
};

const removeV25ThroughV28 = `
  ALTER TABLE queue DROP COLUMN passive_routine_id;
  ALTER TABLE queue DROP COLUMN for_routine;
  ALTER TABLE bots DROP COLUMN stale_noticed_day;
  DROP TABLE bot_renders;
  DROP TABLE thread_user_messages;
  DROP TABLE thread_reported_runs;
  DROP TABLE thread_routine_messages;
  ALTER TABLE threads DROP COLUMN held_user_input;
  ALTER TABLE threads DROP COLUMN held_source_run_id;
  ALTER TABLE threads DROP COLUMN held_routine_firing;
  ALTER TABLE threads DROP COLUMN routine_failure_run_id;
  ALTER TABLE threads DROP COLUMN routine_failure_firing;
  ALTER TABLE routines DROP COLUMN last_success_firing;
`;

describe("BotStore", () => {
  it.effect("keeps damaged routine schedules visible and allows repair or removal", () =>
    Effect.gen(function* () {
      const file = yield* filePath;
      const store = yield* BotStore.make(file);
      yield* store.createBot(
        { id: "bot", name: "Bot", modelSelection: MODEL, createdAt: AT },
        "auto",
      );
      const schedule = { type: "daily", time: "09:00" } as const;
      const routine = { title: "Check", prompt: "Check CI", schedule, nextDueAt: AT };
      const healthy = yield* store.addRoutine("bot", routine);
      using sqlite = new NodeSqlite.DatabaseSync(file);
      const corrupt = sqlite.prepare("UPDATE routines SET schedule = ? WHERE id = ?");
      for (const minutes of [1, 525_600]) {
        const valid = { type: "every", minutes } as const;
        corrupt.run(JSON.stringify(valid), healthy);
        expect(yield* store.listRoutines("bot")).toEqual([
          { botId: "bot", id: healthy, ...routine, schedule: valid },
        ]);
      }
      corrupt.run(JSON.stringify(schedule), healthy);
      for (const broken of [
        "{",
        "null",
        '{"time":"09:00"}',
        '{"type":"weekly"}',
        '{"type":"daily","time":9}',
        '{"type":"daily","time":"09:00","weekdays":[0]}',
        '{"type":"every","minutes":"5"}',
        '{"type":"every","minutes":0}',
        '{"type":"every","minutes":-5}',
        '{"type":"every","minutes":5.5}',
        '{"type":"every","minutes":525601}',
        '{"type":"every","minutes":1e15}',
        '{"type":"cron","expression":[]}',
      ]) {
        const id = yield* store.addRoutine("bot", routine);
        corrupt.run(broken, id);
        expect(yield* store.listRoutines("bot")).toEqual([
          { botId: "bot", id: healthy, ...routine },
          {
            botId: "bot",
            id,
            ...routine,
            schedule: { type: "cron", expression: "" },
            nextDueAt: null,
          },
        ]);
        expect(yield* store.updateRoutine("bot", id, { schedule, nextDueAt: AT })).toBe(true);
        expect((yield* store.listRoutines("bot"))[1]).toEqual({ botId: "bot", id, ...routine });
        corrupt.run(broken, id);
        expect(yield* store.removeRoutine("bot", id)).toBe(true);
      }
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("stores sparse positions and leaves omitted bots in their previous order", () =>
    Effect.gen(function* () {
      const store = yield* BotStore.make(":memory:");
      for (const [offset, id] of ["first", "second", "third", "fourth", "fifth"].entries()) {
        yield* store.createBot(
          {
            id,
            name: id,
            modelSelection: MODEL,
            createdAt: `2026-11-01T00:00:00.00${offset}Z`,
          },
          "auto",
        );
      }
      expect(yield* store.reorderBots([{ botId: "third", index: 8 }])).toBe("third");
      expect(
        yield* store.reorderBots([
          { botId: "missing", index: 0 },
          { botId: "fifth", index: 3 },
          { botId: "second", index: 8 },
        ]),
      ).toBe("fifth");
      expect(yield* store.reorderBots([{ botId: "fifth", index: 3 }])).toBeNull();
      const expected = [
        ["fifth", 3],
        ["second", 8],
        ["third", 8],
        ["first", null],
        ["fourth", null],
      ];
      expect((yield* store.listBots()).map(({ id }) => id)).toEqual(expected.map(([id]) => id));
      expect((yield* store.listBotSummaries()).map(({ id, sortIndex }) => [id, sortIndex])).toEqual(
        expected,
      );
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("sets missing memory cursors to the upgrade boundary only", () =>
    Effect.gen(function* () {
      const file = yield* filePath;
      const addChat = (store: BotStore.BotStore["Service"], botId: string, body: string) =>
        store.addChat({ id: `${botId}-${body}`, botId, role: "user", text: body, createdAt: AT });
      yield* Effect.scoped(
        Effect.gen(function* () {
          const store = yield* BotStore.make(file);
          for (const id of ["no-cursor", "has-cursor"]) {
            yield* store.createBot({ id, name: id, modelSelection: MODEL, createdAt: AT }, "auto");
            yield* addChat(store, id, "Before upgrade");
            yield* store.addMemoryInput(id, "worker", "Old report", "worker:old");
            yield* store.addMemoryInput(id, "flush", "Old flush");
          }
          yield* store.writeMemoryState("has-cursor", { chatSeq: 0 });
        }),
      );
      {
        using db = new NodeSqlite.DatabaseSync(file);
        db.exec(`${removeV25ThroughV28}
          DROP INDEX thread_routine_runs_by_message;
          DROP TABLE thread_routine_runs;
          DROP INDEX queue_routine_message;
          DROP INDEX threads_routine_message;
          DROP INDEX chat_routine_message;
          ALTER TABLE chat DROP COLUMN routine_message_id;
          ALTER TABLE threads DROP COLUMN routine_message_id;
          ALTER TABLE queue DROP COLUMN is_routine_trigger;
          ALTER TABLE queue DROP COLUMN originally_wakes;
          ALTER TABLE queue DROP COLUMN routine_id;
          ALTER TABLE questions DROP COLUMN can_settle;
          ALTER TABLE questions ADD COLUMN follow_up_key TEXT;
          ALTER TABLE questions ADD COLUMN draft_version TEXT;
          PRAGMA user_version = 21;`);
      }
      const store = yield* BotStore.make(file);
      yield* addChat(store, "no-cursor", "After upgrade");
      yield* store.addMemoryInput("no-cursor", "worker", "Replayed old report", "worker:old");
      yield* store.addMemoryInput("no-cursor", "flush", "New flush");
      const upgraded = (yield* store.getMemoryState("no-cursor"))!;
      expect(upgraded.state.chatSeq).toBe(1);
      const batch = yield* store.memoryBatch("no-cursor", upgraded.state.chatSeq!);
      expect(batch.chat.map(({ text }) => text)).toEqual(["After upgrade"]);
      expect(batch.inputs.map(({ text }) => text)).toEqual(["New flush"]);
      expect((yield* store.getMemoryState("has-cursor"))?.state.chatSeq).toBe(0);
      expect((yield* store.memoryBatch("has-cursor", 0)).inputs.map(({ text }) => text)).toEqual([
        "Old report",
        "Old flush",
      ]);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("keeps one open item and one assigned wake per follow-up key", () =>
    Effect.gen(function* () {
      const store = yield* BotStore.make(":memory:");
      const followUp = {
        channelId: "chat",
        delegationId: "delegation",
        conversationId: "conversation",
        anchorMessageId: "message",
        scope: "chain" as const,
        untilMessageId: null,
        untilAt: null,
        linkedThreadIds: ["agent"],
      };
      const assign = (botId: string) =>
        store.assignFollowUp(botId, followUp, "Title", "", AT, (id) => `assigned ${id}`);
      const first = yield* assign("bot");
      expect(yield* assign("other")).toEqual({ ...first, created: false });
      expect(yield* store.listFollowUps("chat")).toMatchObject([
        { item: { followUp }, botId: "bot" },
      ]);
      expect(yield* store.queued("bot")).toHaveLength(1);
      expect(yield* store.queued("other")).toHaveLength(0);
      expect(yield* store.reconcileFollowUp(first.itemId, AT, AT)).toBe(true);
      expect(yield* store.reconcileFollowUp(first.itemId, AT, AT)).toBe(false);
      expect((yield* store.listItems("bot"))[0]?.status).toBe("done");
      expect(yield* store.reconcileFollowUp(first.itemId, null, AT)).toBe(true);
      expect((yield* store.listItems("bot"))[0]?.status).toBe("open");
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("gives a failed turn's events back, and drops one that keeps failing", () =>
    Effect.gen(function* () {
      const store = yield* BotStore.make(":memory:");
      yield* store.enqueue("bot", "worker stopped", true, AT);
      yield* store.enqueue("bot", "unclaimed completion", false, AT);
      const [worker, unclaimed] = yield* store.queued("bot");
      const fail = (runId: string) =>
        Effect.gen(function* () {
          yield* store.startTurn(
            { botId: "bot", runId, threadId: "work", startedAt: AT },
            [],
            [worker!.id],
          );
          expect(yield* store.queued("bot")).toEqual([unclaimed]);
          return (yield* store.endTurn("bot", runId, [], AT, true)).dropped;
        });
      expect(yield* fail("run-1")).toEqual([]);
      // Back, but waiting for the next wake, so a failure does not start another turn by itself.
      expect(yield* store.queued("bot")).toEqual([{ ...worker, wakes: false }, unclaimed]);
      expect(yield* fail("run-2")).toEqual([]);
      expect(yield* fail("run-3")).toEqual(["worker stopped"]);
      expect(yield* store.queued("bot")).toEqual([unclaimed]);

      yield* store.enqueue("bot", "routine due", true, AT);
      const held = yield* store.queued("bot");
      yield* store.startTurn(
        { botId: "bot", runId: "run-4", threadId: "work", startedAt: AT },
        [],
        held.map((event) => event.id),
      );
      yield* store.enqueue("bot", "arrived meanwhile", false, AT);
      expect(yield* store.endTurn("bot", "run-4", [], AT)).toEqual({ dropped: [], renders: [] });
      expect((yield* store.queued("bot")).map((event) => event.text)).toEqual([
        "arrived meanwhile",
      ]);
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("persists the first handoff on the worker even after the bot turn ends", () =>
    Effect.gen(function* () {
      const file = yield* filePath;
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      yield* fs.makeDirectory(path.dirname(file), { recursive: true });
      const thread = {
        botId: "old",
        threadId: "worker",
        projectId: "project",
        itemId: null,
        follow: "now" as const,
        createdAt: AT,
      };
      const write = Effect.gen(function* () {
        yield* Effect.sync(() => seedLegacy(file));
        const store = yield* BotStore.make(file);
        yield* store.addThread({ ...thread, threadId: "without-words" });
        yield* store.addChat({
          id: "steered",
          botId: "old",
          role: "user",
          createdAt: AT,
          text: "Stable, please.",
        });
        yield* store.markAnswered("old", "run", ["steered"]);
        const words = yield* store.turnUserWords("old", "run");
        expect(words).toEqual({
          messages: [
            { id: "old-message", text: "Keep this", createdAt: AT },
            { id: "steered", text: "Stable, please.", createdAt: AT },
          ],
        });
        yield* store.addThread({
          ...thread,
          firstUserWords: { messages: words!.messages.map(({ id, text }) => ({ id, text })) },
        });
        yield* store.addThread({ ...thread, threadId: "tracked" }, words);
        yield* store.recordForwardedUserWords("tracked", words!);
        yield* store.endTurn("old", "run", [], AT);
      });
      yield* Effect.scoped(write);
      yield* Effect.sync(() => {
        const db = new NodeSqlite.DatabaseSync(file);
        try {
          db.prepare(
            "UPDATE threads SET first_user_words = json_set(first_user_words, '$.precedingReply', ?) WHERE thread_id = ?",
          ).run("Which release?", "worker");
          db.prepare("UPDATE bots SET seen_packet = ? WHERE id = ?").run(
            JSON.stringify({
              model: JSON.stringify(MODEL),
              sections: { brief: "old brief", notebook: "old notebook", questions: "" },
            }),
            "old",
          );
        } finally {
          db.close();
        }
      });
      const reopened = yield* BotStore.make(file);
      expect(yield* reopened.seenModel("old")).toEqual(MODEL);
      const seen = yield* reopened.seenPacket("old", MODEL);
      expect(seen).not.toBeNull();
      const packet = buildPacket(
        {
          name: "Old bot",
          instructions: "",
          tool: "t3bot",
          workspace: { items: [], routines: [], threads: [] },
          memoryPath: "/memory",
          memoryIndex: "# Memory",
          skillsPath: "/skills",
          sharedSkillsPath: "/shared",
          skills: [],
          recentChat: [],
          newMessages: [],
          questions: [],
          events: [],
          now: DateTime.toDateUtc(DateTime.makeUnsafe(AT)),
          firstTurnToday: false,
          connectors: [],
          threadModel: "codex",
          attachmentsDir: "/attachments",
        },
        seen,
      );
      expect(packet.text.match(/^## .+$/gm)).toEqual([
        "## Instructions",
        "## How to act",
        "## Items",
        "## Routines",
        "## Memory",
        "## Reference files",
      ]);
      expect(yield* reopened.forwardedUserWords("worker")).toEqual([]);
      expect(yield* reopened.forwardedUserWords("tracked")).toEqual([
        { id: "old-message", text: "Keep this", createdAt: AT },
        { id: "steered", text: "Stable, please.", createdAt: AT },
      ]);
      expect(yield* reopened.firstUserWords("without-words")).toBeNull();
      expect(yield* reopened.firstUserWords("worker")).toEqual({
        messages: [
          { id: "old-message", text: "Keep this" },
          { id: "steered", text: "Stable, please." },
        ],
      });
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("keeps one Sent receipt when a confirmed message is recorded again", () =>
    Effect.gen(function* () {
      const store = yield* BotStore.make(":memory:");
      const receipt = {
        id: "sent",
        botId: "bot",
        role: "event",
        text: "Sent text",
        createdAt: AT,
        event: { kind: "sent", channelId: "chat", conversationId: "room", messageId: "out" },
      } as const;
      expect(yield* store.addChat(receipt, true)).toBe(true);
      expect(yield* store.addChat({ ...receipt, text: "Duplicate" }, true)).toBe(false);
      expect((yield* store.chatPage("bot", 2)).chat).toMatchObject([receipt]);
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("keeps a scan's newer mention watermark when a due read finishes later", () =>
    Effect.gen(function* () {
      const store = yield* BotStore.make(":memory:");
      const older = "2026-11-01T08:00:00.1239+08:00";
      const newer = "2026-11-01T00:00:00.124Z";
      yield* store.markMentionPending("chat", "conversation", older, AT, AT);
      const read = yield* Deferred.make<void>();
      const finish = yield* Deferred.make<void>();
      const due = yield* Effect.forkChild(
        Effect.gen(function* () {
          const [mark] = yield* store.dueMentions(AT);
          yield* Deferred.succeed(read, undefined);
          yield* Deferred.await(finish);
          yield* store.markMentionHandled(mark!.channelId, mark!.conversationId, mark!.pendingAt!);
        }),
      );
      yield* Deferred.await(read);
      yield* store.markMentionHandled("chat", "conversation", newer);
      yield* Deferred.succeed(finish, undefined);
      yield* Fiber.join(due);
      expect(yield* store.listMentions("chat")).toMatchObject([
        { handledThrough: newer, pendingAt: null, dueAt: null },
      ]);
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("returns empty and exact-sized pages scoped to one bot", () =>
    Effect.gen(function* () {
      const store = yield* BotStore.make(yield* filePath);
      const empty = { chat: [], hasOlder: false, beforeSeq: null };
      expect(yield* store.chatPage("bot", 2)).toEqual(empty);
      for (const id of ["bot", "other"]) {
        yield* store.addChat({
          id: `${id}-first`,
          botId: id,
          role: "event",
          text: "Event",
          createdAt: AT,
        });
        yield* store.addChat({
          id: `${id}-second`,
          botId: id,
          role: "bot",
          text: "Reply",
          createdAt: AT,
        });
      }
      const exact = yield* store.chatPage("bot", 2, 3);
      expect(exact.chat.map(({ id, seq }) => [id, seq])).toEqual([
        ["bot-first", 1],
        ["bot-second", 2],
      ]);
      expect(exact).toMatchObject({ hasOlder: false, beforeSeq: null });
      const newest = yield* store.chatPage("bot", 1);
      expect(newest).toMatchObject({ chat: [{ seq: 2 }], hasOlder: true, beforeSeq: 2 });
      expect(yield* store.chatPage("bot", 1, 2)).toMatchObject({
        chat: [{ seq: 1, role: "event" }],
        hasOlder: false,
        beforeSeq: null,
      });
      expect(yield* store.chatPage("bot", 2, 1)).toEqual(empty);
    }).pipe(Effect.provide(NodeServices.layer)),
  );
  it.effect(
    "upgrades a v1 database, writes through the service, and preserves encodings on reopen",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const file = yield* filePath;
        yield* fs.makeDirectory(path.dirname(file), { recursive: true });
        seedLegacy(file);
        const scope = yield* Scope.make();
        yield* Effect.addFinalizer(() => Scope.close(scope, Exit.void));
        const store = yield* BotStore.make(file).pipe(Scope.provide(scope));
        expect(yield* store.getBot("old")).toMatchObject({
          id: "old",
          name: "Old bot",
          modelSelection: MODEL,
          workThreadId: "work",
          workProjectId: "project",
          turnsToday: 0,
          paused: false,
        });
        expect(yield* store.recentChat("old", 10)).toEqual([
          {
            id: "old-message",
            botId: "old",
            role: "user",
            text: "Keep this",
            createdAt: AT,
            turnRunId: "run",
          },
        ]);
        expect(yield* store.getTurn("old")).toMatchObject({
          runId: "run",
          answersUser: true,
          said: false,
        });
        expect(yield* store.workingSince("old")).toBe(AT);
        expect(yield* store.unseenCount("old")).toBe(0);
        const settings = {
          ...(yield* store.getBot("old"))!.settings,
          runtimeMode: "full-access" as const,
          turnsPerDay: 42,
        };
        yield* store.setSettings("old", settings);
        const schedule = { type: "daily", time: "09:00" } as const;
        const routine = yield* store.addRoutine("old", {
          title: "Check",
          prompt: "Check CI",
          schedule,
          nextDueAt: AT,
        });
        yield* store.addThread({
          threadId: "routine-worker",
          botId: "old",
          projectId: "project",
          itemId: null,
          routineId: routine,
          follow: "attention",
          createdAt: AT,
        });
        using legacy = new NodeSqlite.DatabaseSync(file);
        legacy
          .prepare("INSERT INTO memory (bot_id, text) VALUES (?, ?)")
          .run("old", "Keep releases safe");
        yield* store.endTurn(
          "old",
          "run",
          [
            {
              id: "reply",
              botId: "old",
              role: "bot",
              text: "Done",
              createdAt: AT,
              renders: [{ attachmentId: "page", title: "Report", height: 400 }],
            },
          ],
          AT,
        );
        yield* store.recordSent("old", "chat", "sent", AT);
        yield* store.recordSent("old", "chat", "sent", AT);
        yield* store.markMentionPending("chat", "conversation", AT, "2026-11-02", "2026-10-01");
        yield* store.markMentionPending(
          "chat",
          "conversation",
          "2026-11-03",
          "2026-11-04",
          "ignored",
        );
        expect(yield* store.listBotSummaries()).toMatchObject([{ id: "old", sortIndex: null }]);
        yield* store.reorderBots([{ botId: "old", index: 4 }]);
        yield* Scope.close(scope, Exit.void);
        const closed = yield* Effect.flip(store.listBots());
        expect(closed).toMatchObject({ _tag: "BotStoreError", operation: "listBots", path: file });
        const reopened = yield* BotStore.make(file);
        expect(yield* reopened.listBotSummaries()).toMatchObject([{ id: "old", sortIndex: 4 }]);
        expect(yield* reopened.getBot("old")).toMatchObject({
          settings: { runtimeMode: "full-access", turnsPerDay: 42 },
        });
        expect(yield* reopened.getTurn("old")).toBeNull();
        expect(yield* reopened.workingSince("old")).toBeNull();
        expect(yield* reopened.listLegacyMemory("old")).toEqual([
          { id: 1, text: "Keep releases safe" },
        ]);
        expect(yield* reopened.listRoutines("old")).toEqual([
          {
            id: routine,
            botId: "old",
            title: "Check",
            prompt: "Check CI",
            schedule,
            nextDueAt: AT,
          },
        ]);
        expect(yield* reopened.getThread("routine-worker")).toMatchObject({
          itemId: null,
          routineId: routine,
          routineMessageId: null,
          heldUserInput: null,
          heldSourceRunId: null,
          routineFailureRunId: null,
        });
        expect(yield* reopened.listSuccessfulRoutineFirings()).toEqual([]);
        expect((yield* reopened.recentChat("old", 10)).at(-1)).toMatchObject({
          renders: [{ attachmentId: "page", title: "Report", height: 400 }],
        });
        expect(yield* reopened.sentByBots("chat", ["sent", "user"])).toEqual(new Set(["sent"]));
        expect(yield* reopened.dueMentions("2026-11-02")).toEqual([
          {
            channelId: "chat",
            conversationId: "conversation",
            handledThrough: "2026-10-01",
            pendingAt: "2026-11-03",
            dueAt: "2026-11-02",
          },
        ]);
        yield* reopened.markMentionHandled("chat", "conversation", "2026-11-03");
        expect(yield* reopened.dueMentions("2026-12-01")).toEqual([]);
        // The rebuilt chat table takes the service's event lines and keeps the old rows.
        yield* reopened.addChat({
          id: "routine",
          botId: "old",
          role: "event",
          text: "Routine ran",
          createdAt: "2026-11-02",
        });
        expect((yield* reopened.recentChat("old", 10)).at(-1)?.role).toBe("event");
        expect((yield* reopened.recentConversation("old", 10)).at(-1)?.id).toBe("reply");
        const raw = new NodeSqlite.DatabaseSync(file);
        try {
          expect(raw.prepare("PRAGMA user_version").get()?.user_version).toBe(28);
          expect(
            raw
              .prepare("SELECT attachments, routine_message_id FROM chat WHERE id = 'reply'")
              .get(),
          ).toEqual({ attachments: null, routine_message_id: null });
          expect(
            raw.prepare("SELECT model_selection, settings FROM bots WHERE id = 'old'").get(),
          ).toEqual({
            model_selection: JSON.stringify(MODEL),
            settings: JSON.stringify(settings),
          });
          expect(
            raw.prepare("SELECT schedule FROM routines WHERE id = ?").get(routine)?.schedule,
          ).toBe(JSON.stringify(schedule));
        } finally {
          raw.close();
        }
      }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("backfills queued routine_id and originally_wakes when upgrading from v23 to v24", () =>
    Effect.gen(function* () {
      const file = yield* filePath;
      let routineId = 0;
      yield* Effect.scoped(
        Effect.gen(function* () {
          const store = yield* BotStore.make(file);
          yield* store.createBot(
            { id: "bot", name: "Bot", modelSelection: MODEL, createdAt: AT },
            "auto",
          );
          routineId = yield* store.addRoutine("bot", {
            title: "Daily digest",
            prompt: "Check feeds",
            schedule: { type: "daily", time: "09:00" },
            nextDueAt: null,
          });
        }),
      );
      // Simulate a v23 database with a queued routine trigger and a waking item event.
      {
        using db = new NodeSqlite.DatabaseSync(file);
        db.exec(`${removeV25ThroughV28}
          DROP INDEX thread_routine_runs_by_message;
            DROP TABLE thread_routine_runs;
            DROP INDEX queue_routine_message;
            DROP INDEX threads_routine_message;
            DROP INDEX chat_routine_message;
            ALTER TABLE chat DROP COLUMN routine_message_id;
            ALTER TABLE threads DROP COLUMN routine_message_id;
            ALTER TABLE queue DROP COLUMN is_routine_trigger;
            ALTER TABLE queue DROP COLUMN originally_wakes;
            ALTER TABLE queue DROP COLUMN routine_id;
            UPDATE bots SET last_turn_day = '2026-11-01' WHERE id = 'bot';
            PRAGMA user_version = 23;`);
        db.prepare(
          `INSERT INTO chat (id, bot_id, seq, role, text, created_at, event)
             VALUES ('msg_routine_legacy', 'bot', 1, 'event', 'Routine "Daily digest" triggered', ?, '{"kind":"routine"}')`,
        ).run(AT);
        db.prepare(
          `INSERT INTO queue (bot_id, text, wakes, created_at, routine_message_id)
             VALUES ('bot', ?, 1, ?, 'msg_routine_legacy')`,
        ).run(`Routine ${routineId} "Daily digest" is due. Check feeds`, AT);
        // A v23 waking item event that already failed once (wakes=0, attempts=1) before upgrade.
        db.prepare(
          `INSERT INTO queue (bot_id, text, wakes, attempts, created_at, routine_message_id)
             VALUES ('bot', 'Thread item-1 completed.', 0, 1, ?, NULL)`,
        ).run(AT);
      }
      const upgraded = yield* BotStore.make(file);
      expect(yield* upgraded.getBot("bot")).toMatchObject({
        lastTurnDay: "2026-11-01",
        staleNoticedDay: "2026-11-01",
      });
      const queued = yield* upgraded.queued("bot");
      expect(queued).toHaveLength(2);
      yield* upgraded.startTurn(
        { botId: "bot", runId: "r1", threadId: "t1", startedAt: AT },
        [],
        queued.map((event) => event.id),
      );
      expect(yield* upgraded.turnRoutineMessageIdForRoutine("bot", "r1", routineId)).toBe(
        "msg_routine_legacy",
      );
      expect(yield* upgraded.turnReplyRoutineMessageId("bot", "r1")).toBeNull();
      expect(yield* upgraded.endTurn("bot", "r1", [], AT, true)).toMatchObject({ dropped: [] });
      expect(yield* upgraded.queued("bot")).toEqual([queued[1]]);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "backfills v24 Routine failures with known firings and retires them after the next success",
    () =>
      Effect.gen(function* () {
        const file = yield* filePath;
        const botId = "bot";
        const seeded = yield* Effect.scoped(
          Effect.gen(function* () {
            const store = yield* BotStore.make(file);
            yield* store.createBot(
              { id: botId, name: "Bot", modelSelection: MODEL, createdAt: AT },
              "auto",
            );
            const routineId = yield* store.addRoutine(botId, {
              title: "Daily",
              prompt: "Check it",
              schedule: { type: "daily", time: "09:00" },
              nextDueAt: null,
            });
            yield* store.addChat({
              id: "firing-1",
              botId,
              role: "event",
              text: "Routine fired",
              createdAt: AT,
            });
            for (const [threadId, routineMessageId, lastRunKey] of [
              ["known", "firing-1", "run:old:failed"],
              ["missing-firing", "missing", "run:other:failed"],
              ["not-failed", "firing-1", "run:complete:completed"],
            ] as const) {
              yield* store.addThread({
                threadId,
                botId,
                routineId,
                routineMessageId,
                projectId: "project",
                itemId: null,
                follow: "routine",
                createdAt: AT,
              });
              yield* store.updateThread(threadId, { lastRunKey }, AT);
            }
            return routineId;
          }),
        );
        {
          using db = new NodeSqlite.DatabaseSync(file);
          db.exec(`${removeV25ThroughV28} PRAGMA user_version = 24;`);
        }
        const store = yield* BotStore.make(file);
        const failed = (yield* store.getThread("known"))!;
        expect(failed).toMatchObject({ routineFailureRunId: "run:old", routineFailureFiring: 1 });
        for (const id of ["missing-firing", "not-failed"]) {
          expect(yield* store.getThread(id)).toMatchObject({
            routineFailureRunId: null,
            routineFailureFiring: null,
          });
        }
        expect(
          BotStore.isRoutineFailureSuperseded(
            failed,
            "run:old",
            new Map(yield* store.listSuccessfulRoutineFirings()),
          ),
        ).toBe(false);
        yield* store.addChat({
          id: "firing-2",
          botId,
          role: "event",
          text: "Routine fired again",
          createdAt: AT,
        });
        yield* store.addThread({
          threadId: "new",
          botId,
          routineId: seeded,
          projectId: "project",
          itemId: null,
          follow: "routine",
          createdAt: AT,
        });
        yield* store.recordRoutineWorkerMessage("new", "new-root", "firing-2");
        const firing = yield* store.routineWorkerFiring("new", "new-root");
        yield* store.recordRoutineWorkerResult(
          (yield* store.getThread("new"))!,
          "new-run",
          "new-root",
          firing,
          "completed",
        );
        const successes = new Map(yield* store.listSuccessfulRoutineFirings());
        expect(BotStore.isRoutineFailureSuperseded(failed, "run:old", successes)).toBe(true);
        expect(
          BotStore.isRoutineFailureSuperseded(
            (yield* store.getThread("missing-firing"))!,
            "run:other",
            successes,
          ),
        ).toBe(false);
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect.each(["future", "migration"])(
    "closes after %s failure without committing migration changes",
    (failure) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const file = yield* filePath;
        yield* fs.makeDirectory(path.dirname(file), { recursive: true });
        seedLegacy(file);
        const seed = new NodeSqlite.DatabaseSync(file);
        seed.exec(
          failure === "future"
            ? "PRAGMA user_version = 999"
            : "CREATE TABLE goals (sentinel TEXT); INSERT INTO goals VALUES ('preserved')",
        );
        seed.close();
        const originalExec = NodeSqlite.DatabaseSync.prototype.exec;
        let acquired: NodeSqlite.DatabaseSync | undefined;
        using exec = vi
          .spyOn(NodeSqlite.DatabaseSync.prototype, "exec")
          .mockImplementation(function (this: NodeSqlite.DatabaseSync, sql) {
            acquired = this;
            return originalExec.call(this, sql);
          });
        using close = vi.spyOn(NodeSqlite.DatabaseSync.prototype, "close");
        try {
          const error = yield* Effect.flip(BotStore.make(file));
          expect(error).toMatchObject({ _tag: "BotStoreError", operation: "open", path: file });
          expect(error.cause).toBeInstanceOf(Error);
          expect(close).toHaveBeenCalledTimes(1);
          expect(acquired?.isOpen).toBe(false);
        } finally {
          exec.mockRestore();
          close.mockRestore();
          if (acquired?.isOpen) acquired.close();
        }
        const raw = new NodeSqlite.DatabaseSync(file);
        try {
          expect(raw.prepare("PRAGMA user_version").get()?.user_version).toBe(
            failure === "future" ? 999 : 1,
          );
          expect(raw.prepare("SELECT text FROM chat").get()?.text).toBe("Keep this");
          if (failure === "migration") {
            expect(raw.prepare("SELECT * FROM goals").all()).toEqual([{ sentinel: "preserved" }]);
            expect(
              raw
                .prepare("PRAGMA table_info(bots)")
                .all()
                .map((row) => row.name),
            ).not.toContain("last_turn_day");
            expect(
              raw
                .prepare("PRAGMA table_info(turns)")
                .all()
                .map((row) => row.name),
            ).not.toContain("answers_user");
          }
        } finally {
          raw.close();
        }
      }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("rolls back a failed bot transaction and closes the handle with its scope", () =>
    Effect.gen(function* () {
      const file = yield* filePath;
      const scope = yield* Scope.make();
      yield* Effect.addFinalizer(() => Scope.close(scope, Exit.void));
      const store = yield* BotStore.make(file).pipe(Scope.provide(scope));
      yield* store.createBot(
        { id: "first", name: "First", modelSelection: MODEL, createdAt: AT },
        "auto",
        { id: "message", text: "First" },
      );
      const error = yield* Effect.flip(
        store.createBot(
          { id: "second", name: "Second", modelSelection: MODEL, createdAt: AT },
          "auto",
          { id: "message", text: "Duplicate" },
        ),
      );
      expect(error.operation).toBe("createBot");
      expect(yield* store.getBot("second")).toBeNull();
      expect(yield* store.recentChat("second", 10)).toEqual([]);
      expect(yield* store.recentChat("first", 10)).toMatchObject([{ text: "First" }]);
      using close = vi.spyOn(NodeSqlite.DatabaseSync.prototype, "close");
      yield* Scope.close(scope, Exit.void);
      yield* store.close();
      expect(close).toHaveBeenCalledTimes(1);
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("fetches chat around an older message and cancels waiting user messages", () =>
    Effect.gen(function* () {
      const file = yield* filePath;
      const store = yield* BotStore.make(file);
      yield* store.createBot(
        { id: "bot-cancel", name: "Bot", modelSelection: MODEL, createdAt: AT },
        "auto",
      );
      for (let i = 1; i <= 10; i++) {
        yield* store.addChat({
          id: `msg-${i}`,
          botId: "bot-cancel",
          role: i % 2 === 0 ? "bot" : "user",
          text: `Line ${i}`,
          createdAt: AT,
          turnRunId: i <= 8 ? "run-1" : null,
        });
      }
      const around = yield* store.chatPageAroundMessage("bot-cancel", "msg-2", 20, 8);
      expect(around.targetMessage?.id).toBe("msg-2");
      expect(around.chat.map((m) => m.id)).toContain("msg-2");
      expect(around.chat.every((m) => (m.seq ?? 0) < 8)).toBe(true);

      // Cannot cancel a message already taken by a turn, can cancel a waiting user message.
      expect(yield* store.cancelWaitingMessage("bot-cancel", "msg-1")).toBe(false);
      expect(yield* store.cancelWaitingMessage("bot-cancel", "msg-9")).toBe(true);
      expect(yield* store.cancelWaitingMessage("bot-cancel", "msg-9")).toBe(false);
      expect(yield* store.waitingMessage("bot-cancel", "msg-9")).toBeNull();
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});

it.effect("advances a scheduled routine only with a committed firing", () =>
  Effect.gen(function* () {
    const store = yield* BotStore.make(":memory:");
    const botId = "bot";
    yield* store.createBot(
      { id: botId, name: "Bot", modelSelection: MODEL, createdAt: AT },
      "auto",
    );
    const routineId = yield* store.addRoutine(botId, {
      title: "Check",
      prompt: "Run checks",
      schedule: { type: "cron", expression: "0 9 * * *" },
      nextDueAt: AT,
    });
    const firing = {
      routineId,
      chat: {
        id: "firing",
        botId,
        role: "event",
        text: "Check triggered",
        createdAt: AT,
        event: { kind: "routine" },
      },
    } as const;
    const next = "2026-11-02T00:00:00.000Z";
    const later = "2026-11-03T00:00:00.000Z";

    const results = yield* Effect.forEach(
      [1, 2],
      () => store.enqueueDueRoutine(botId, "Run", AT, firing, AT, next),
      { concurrency: "unbounded" },
    );
    expect(results.filter(Boolean)).toHaveLength(1);
    expect(yield* store.queued(botId)).toMatchObject([{ routineId, routineMessageId: "firing" }]);
    expect(yield* store.recentChat(botId, 10)).toMatchObject([
      { event: { kind: "routine", routineId } },
    ]);
    yield* Effect.flip(
      store.enqueueDueRoutine(botId, "Duplicate chat id", AT, firing, next, later),
    );
    expect((yield* store.listRoutines(botId))[0]?.nextDueAt).toBe(next);
    expect(yield* store.queued(botId)).toHaveLength(1);
    yield* store.enqueue(botId, "Run by hand", true, AT, {
      ...firing,
      chat: { ...firing.chat, id: "manual" },
    });
    expect((yield* store.listRoutines(botId))[0]?.nextDueAt).toBe(next);
    expect((yield* store.recentChat(botId, 10)).at(-1)?.event).toEqual({
      kind: "routine",
      routineId,
    });
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect(
  "exposes accepted workers around the firing and persists terminal attribution with the claim",
  () =>
    Effect.gen(function* () {
      const file = yield* filePath;
      const store = yield* BotStore.make(file);
      const botId = "bot";
      yield* store.createBot(
        { id: botId, name: "Bot", modelSelection: MODEL, createdAt: AT },
        "auto",
      );
      const routineId = yield* store.addRoutine(botId, {
        title: "Check",
        prompt: "Run checks",
        schedule: { type: "cron", expression: "0 9 * * *" },
        nextDueAt: null,
      });
      for (const id of ["firing", "later-firing"]) {
        yield* store.enqueue(botId, "Run", true, AT, {
          routineId,
          chat: {
            id,
            botId,
            role: "event",
            text: "Triggered",
            createdAt: AT,
            event: { kind: "routine" },
          },
        });
      }
      yield* store.addThread({
        threadId: "thread",
        botId,
        routineId,
        routineMessageId: "firing",
        projectId: "project",
        itemId: null,
        follow: "routine",
        createdAt: AT,
      });
      yield* store.recordRoutineSend("thread", "first", "firing", "started", AT);
      const inFlight = { threadId: "thread", runId: "first", status: "queued" };
      const around = yield* store.chatPageAroundMessage(botId, "firing", 20, 1);
      expect(around.targetMessage?.event).toMatchObject({ workers: [inFlight] });
      const page = yield* store.chatPage(botId, 20);
      expect(page.chat[0]?.event).toMatchObject({ workers: [inFlight] });
      expect(page.chat[1]?.event).toEqual({ kind: "routine", routineId });

      const terminal = (runId: string, title: string, updatedAt: string) => ({
        threadId: "thread",
        runId,
        status: "completed",
        title,
        updatedAt,
      });
      const latest = terminal("second", "Latest title", "2026-11-02T00:00:00.000Z");
      const firing = page.chat[0]!.seq;
      const firstClaim = store.markWorkerRunReported("thread", "first", null, {
        botId,
        firing,
        worker: terminal("first", "Original title", AT),
      });
      using db = new NodeSqlite.DatabaseSync(file);
      db.exec(`
        CREATE TRIGGER fail_firing_update BEFORE UPDATE OF event ON chat
        BEGIN
          SELECT RAISE(ABORT, 'firing update failed');
        END;
      `);
      yield* Effect.flip(firstClaim);
      expect(yield* store.workerRunWasReported("thread", "first")).toBe(false);
      db.exec("DROP TRIGGER fail_firing_update");
      expect(yield* firstClaim).toBe(true);
      expect(
        yield* store.markWorkerRunReported("thread", "second", null, {
          botId,
          firing,
          worker: latest,
        }),
      ).toBe(true);
      expect(
        yield* store.markWorkerRunReported("thread", "stale", null, {
          botId,
          firing,
          worker: terminal("stale", "Stale title", AT),
        }),
      ).toBe(true);
      expect(
        yield* store.markWorkerRunReported("thread", "second", null, {
          botId,
          firing: page.chat[1]!.seq,
          worker: latest,
        }),
      ).toBe(false);
      expect((yield* store.recentChat(botId, 10)).map((row) => row.event)).toEqual([
        { kind: "routine", routineId, workers: [latest] },
        { kind: "routine", routineId },
      ]);
      yield* store.updateThread("thread", { lastRunKey: "live:running", status: "running" }, AT);
      expect(yield* store.listRoutineWorkerCandidates(botId)).toMatchObject([
        { routineId, worker: latest, current: { runId: "live", status: "running" } },
      ]);
    }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("keeps held firing workers on reuse and excludes a direct user's later run", () =>
  Effect.gen(function* () {
    const store = yield* BotStore.make(":memory:");
    const botId = "bot";
    const threadId = "worker";
    yield* store.createBot(
      { id: botId, name: "Bot", modelSelection: MODEL, createdAt: AT },
      "auto",
    );
    const routineId = yield* store.addRoutine(botId, {
      title: "Check",
      prompt: "Run checks",
      schedule: { type: "cron", expression: "0 9 * * *" },
      nextDueAt: null,
    });
    for (const id of ["first-firing", "second-firing"]) {
      yield* store.enqueue(botId, "Run", true, AT, {
        routineId,
        chat: {
          id,
          botId,
          role: "event",
          text: "Triggered",
          createdAt: AT,
          event: { kind: "routine" },
        },
      });
    }
    yield* store.addThread({
      threadId,
      botId,
      routineId,
      routineMessageId: "first-firing",
      projectId: "project",
      itemId: null,
      follow: "routine",
      createdAt: AT,
    });
    const [first, second] = (yield* store.chatPage(botId, 20)).chat;
    yield* store.recordRoutineWorkerMessage(threadId, "first-message", "first-firing");
    expect((yield* store.chatPage(botId, 20)).chat[0]?.event).toMatchObject({
      workers: [{ threadId, runId: null, status: "running" }],
    });
    yield* store.holdWorkerRun(threadId, "held-run", "first-message", null, first!.seq, AT);
    yield* store.recordRoutineSend(threadId, "next-run", "second-firing", "started", AT);
    yield* store.updateThread(threadId, { lastRunKey: "next-run:running" }, AT);
    const active = (yield* store.chatPage(botId, 20)).chat;
    expect(active[0]?.event).toMatchObject({
      workers: [{ threadId, runId: "held-run", status: "running" }],
    });
    expect(active[1]?.event).toMatchObject({
      workers: [{ threadId, runId: "next-run", status: "running" }],
    });

    const completed = {
      threadId,
      runId: "next-run",
      title: "Done",
      status: "completed",
      updatedAt: AT,
    };
    yield* store.markWorkerRunReported(threadId, "next-run", null, {
      botId,
      firing: second!.seq,
      worker: completed,
    });
    expect((yield* store.chatPage(botId, 20)).chat[1]?.event).toMatchObject({
      workers: [completed],
    });
    yield* store.resolveThreadRunRoutine(threadId, "next-run", true);
    yield* store.updateThread(
      threadId,
      { lastRunKey: "direct-user-run:running", status: "running" },
      AT,
    );
    const around = yield* store.chatPageAroundMessage(botId, "second-firing", 20);
    expect(around.targetMessage?.event).toMatchObject({ workers: [completed] });
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("rejects ownership registration after its bot was deleted", () =>
  Effect.gen(function* () {
    const store = yield* BotStore.make(":memory:");
    const botId = "bot";
    yield* store.createBot(
      { id: botId, name: "Bot", modelSelection: MODEL, createdAt: AT },
      "auto",
    );
    yield* store.deleteBot(botId);

    const rejected = yield* Effect.flip(
      store.addThread(
        {
          botId,
          threadId: "worker",
          projectId: "project",
          itemId: null,
          follow: "attention",
          createdAt: AT,
        },
        undefined,
        "Continue",
      ),
    );
    expect(rejected).toMatchObject({ _tag: "BotRejection", code: "not_found" });
    expect(yield* store.listItems(botId)).toEqual([]);
    expect(yield* store.listThreads(botId)).toEqual([]);
  }).pipe(Effect.provide(NodeServices.layer)),
);
