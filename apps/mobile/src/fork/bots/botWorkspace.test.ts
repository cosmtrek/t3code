import type { BotConnectorInstance, BotWorkspace } from "@t3tools/fork-client/bots";
import { expect, it, vi } from "vite-plus/test";

import {
  botWorkspaceErrorInSection,
  botWorkspaceNextTime,
  botWorkspaceView,
  invalidatesBotWorkspace,
  runBotWorkspaceAction,
} from "./botWorkspace";

const connector = (id: string): BotConnectorInstance => ({
  id,
  name: id,
  kind: "chat",
  status: "ok",
  reason: null,
  operations: [],
  info: {},
});

const profile: BotWorkspace = {
  bot: {
    lastTurnDay: null,
    turnsToday: 0,
    settings: {
      turnsPerDay: 0,
      threadModel: null,
      memoryModel: null,
      runtimeMode: "approval-required",
      connectors: {
        on: { enabled: true, permissions: {}, config: {} },
        off: { enabled: false, permissions: {}, config: {} },
      },
    },
  },
  instructions: "Watch releases.",
  items: [],
  threads: [
    {
      itemId: null,
      threadId: "finished",
      status: "failed",
      takenOver: false,
      follow: "now",
      title: null,
      createdAt: "2026-11-29T10:00:00Z",
    },
  ],
  routines: [],
  memory: {
    path: "/workspace/memory",
    fileCount: 0,
    updatedAt: null,
    threadId: null,
    lastRun: null,
  },
  skills: [],
  connectors: [connector("off"), connector("unknown"), connector("on")],
};

it("files a finished loose thread under Done and lists only enabled connectors", () => {
  const view = botWorkspaceView(profile);
  expect(view.active).toEqual([]);
  expect(view.done).toEqual([{ kind: "thread", thread: profile.threads[0] }]);
  expect(view.connectors.map((instance) => instance.id)).toEqual(["on"]);
});

it("files a settled managed thread under Done even while its item and live run are active", () => {
  const thread = { ...profile.threads[0]!, threadId: "settled", itemId: 1, settled: true };
  const item = {
    id: 1,
    title: "Ship",
    status: "open",
    note: "",
    updatedAt: "2026-11-29T10:00:00Z",
    setAside: false,
  } as const;
  const view = botWorkspaceView(
    { ...profile, items: [item], threads: [thread] },
    new Map([["settled", { status: "working", startedAt: null, updatedAt: thread.createdAt }]]),
  );
  expect(view.active).toEqual([{ kind: "item", item, threads: [] }]);
  expect(view.done).toEqual([{ kind: "thread", thread }]);
});

it("shows an action's error in its section only while the open tab renders that section", () => {
  const settled = botWorkspaceView({
    ...profile,
    items: [
      {
        id: 1,
        title: "Ship",
        status: "open",
        note: "",
        updatedAt: "2026-11-29T10:00:00Z",
        setAside: true,
      },
    ],
    routines: [
      {
        id: 2,
        title: "Daily",
        prompt: "",
        schedule: { type: "every", minutes: 60 },
        nextDueAt: null,
      },
    ],
  });
  const bare = botWorkspaceView({ ...profile, threads: [] });
  expect(botWorkspaceErrorInSection(settled, "profile", "reopen")).toBe(false);
  expect(botWorkspaceErrorInSection(settled, "work", "reopen")).toBe(true);
  expect(botWorkspaceErrorInSection(bare, "work", "reopen")).toBe(false);
  for (const action of ["run", "remove"] as const) {
    expect(botWorkspaceErrorInSection(settled, "work", action)).toBe(true);
    expect(botWorkspaceErrorInSection(settled, "profile", action)).toBe(false);
    expect(botWorkspaceErrorInSection(bare, "work", action)).toBe(false);
  }
  const withReady = botWorkspaceView({
    ...profile,
    items: [
      {
        id: 3,
        title: "Review PR",
        status: "open",
        note: "",
        updatedAt: "2026-11-29T10:00:00Z",
        setAside: false,
      },
    ],
  });
  for (const action of ["settle-item", "settle-thread"] as const) {
    expect(botWorkspaceErrorInSection(withReady, "work", action)).toBe(true);
    expect(botWorkspaceErrorInSection(withReady, "profile", action)).toBe(false);
    expect(botWorkspaceErrorInSection(bare, "work", action)).toBe(false);
  }
});

it("follows both chat and profile events for this bot on the shared stream", () => {
  for (const scope of ["chat", "profile", undefined] as const) {
    const event =
      scope === undefined
        ? { type: "bots", botId: "our-bot" }
        : { type: "bots", botId: "our-bot", scope };
    expect(invalidatesBotWorkspace(event, "our-bot")).toBe(true);
    expect(invalidatesBotWorkspace(event, "other-bot")).toBe(false);
  }
  expect(invalidatesBotWorkspace({ type: "bot-activity", botId: "our-bot" }, "our-bot")).toBe(
    false,
  );
});

it("shows the local next-run time with a day when the run crosses midnight", () => {
  const now = Date.parse("2026-11-29T23:00:00");
  expect(botWorkspaceNextTime("2026-11-29T23:55:30", now)).toBe("23:55");
  expect(botWorkspaceNextTime("2026-11-30T00:10:30", now)).toBe("tomorrow 00:10");
  expect(botWorkspaceNextTime("invalid", now)).toBe("");
});

it("rechecks operation permission, serializes writes, and releases the lock on failure", async () => {
  const request = Promise.withResolvers<void>();
  const post = vi.fn().mockReturnValueOnce(request.promise).mockResolvedValue(undefined);
  const canOperate = vi.fn().mockReturnValue(false);
  const onPending = vi.fn();
  const onError = vi.fn();
  const lock = { pending: false };
  const input = { botId: "our-bot", post, canOperate, onPending, onError, lock };

  await runBotWorkspaceAction({ ...input, action: { type: "reopen", itemId: 20 } });
  expect(post).not.toHaveBeenCalled();

  canOperate.mockReturnValue(true);
  const first = runBotWorkspaceAction({ ...input, action: { type: "run", routineId: 10 } });
  await runBotWorkspaceAction({ ...input, action: { type: "remove", routineId: 10 } });
  expect(post.mock.calls).toEqual([["/bots/routine/run", { botId: "our-bot", routineId: 10 }]]);

  request.reject(new Error("That routine does not exist."));
  await first;
  expect(onError.mock.calls).toEqual([[null], ["That routine does not exist."]]);
  expect(onPending.mock.calls).toEqual([[true], [false]]);

  await runBotWorkspaceAction({ ...input, action: { type: "reopen", itemId: 20 } });
  expect(post).toHaveBeenLastCalledWith("/bots/item/reopen", { botId: "our-bot", itemId: 20 });
  await runBotWorkspaceAction({ ...input, action: { type: "settle-item", itemId: 21 } });
  expect(post).toHaveBeenLastCalledWith("/bots/item/done", { botId: "our-bot", itemId: 21 });
  await runBotWorkspaceAction({
    ...input,
    action: { type: "settle-thread", threadId: "t-ready" },
  });
  expect(post).toHaveBeenLastCalledWith("/bots/thread/settle", {
    botId: "our-bot",
    threadId: "t-ready",
  });
  await runBotWorkspaceAction({ ...input, action: { type: "remove", routineId: 10 } });
  expect(post).toHaveBeenLastCalledWith("/bots/routine/remove", {
    botId: "our-bot",
    routineId: 10,
  });
  expect(onError).toHaveBeenLastCalledWith(null);
});
