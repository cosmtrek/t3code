import type { BotConnectorInstance, BotProfile } from "@t3tools/fork-client/bots";
import { expect, it, vi } from "vite-plus/test";

import {
  botNotebookErrorInSection,
  botNotebookNextTime,
  botNotebookView,
  invalidatesBotNotebook,
  runBotNotebookAction,
} from "./botNotebook";

const connector = (id: string): BotConnectorInstance => ({
  id,
  name: id,
  kind: "chat",
  status: "ok",
  reason: null,
  operations: [],
  info: {},
});

const profile: BotProfile = {
  bot: {
    lastTurnDay: null,
    turnsToday: 0,
    settings: {
      turnsPerDay: 0,
      maxThreads: 0,
      threadModel: null,
      runtimeMode: "approval-required",
      connectors: {
        on: { enabled: true, permissions: {}, config: {} },
        off: { enabled: false, permissions: {}, config: {} },
      },
    },
  },
  role: "Watch releases.",
  notebook: {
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
    memory: [],
  },
  notesPath: "",
  notes: [],
  skills: [],
  connectors: [connector("off"), connector("unknown"), connector("on")],
};

it("counts finished-only work as Done and lists just the empty Profile sections", () => {
  const view = botNotebookView(profile);
  expect(view.inProgressCount).toBe(0);
  expect(view.doneCount).toBe(1);
  expect(view.finished.map((thread) => thread.threadId)).toEqual(["finished"]);
  expect(view.connectors.map((instance) => instance.id)).toEqual(["on"]);
  expect(view.profileEmpty).toEqual(["No routines", "No memory", "No notes", "No skills"]);

  const empty = botNotebookView({
    ...profile,
    role: "  ",
    notebook: { ...profile.notebook, threads: [] },
    connectors: profile.connectors.filter(({ id }) => id !== "on"),
  });
  expect(empty.doneCount).toBe(0);
  expect(empty.profileEmpty).toContain("No role");
  expect(empty.profileEmpty).toContain("No connectors");
});

it("shows an action's error in its section only while the open tab renders that section", () => {
  const settled = botNotebookView({
    ...profile,
    notebook: {
      ...profile.notebook,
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
    },
  });
  const bare = botNotebookView({ ...profile, notebook: { ...profile.notebook, threads: [] } });
  expect(botNotebookErrorInSection(settled, "items", "handback")).toBe(true);
  expect(botNotebookErrorInSection(settled, "profile", "handback")).toBe(false);
  expect(botNotebookErrorInSection(settled, "items", "reopen")).toBe(true);
  expect(botNotebookErrorInSection(bare, "items", "reopen")).toBe(false);
  expect(botNotebookErrorInSection(settled, "profile", "run")).toBe(true);
  expect(botNotebookErrorInSection(settled, "items", "run")).toBe(false);
  expect(botNotebookErrorInSection(bare, "profile", "run")).toBe(false);
});

it("follows both chat and profile events for this bot on the shared stream", () => {
  for (const scope of ["chat", "profile", undefined] as const) {
    const event =
      scope === undefined
        ? { type: "bots", botId: "our-bot" }
        : { type: "bots", botId: "our-bot", scope };
    expect(invalidatesBotNotebook(event, "our-bot")).toBe(true);
    expect(invalidatesBotNotebook(event, "other-bot")).toBe(false);
  }
  expect(invalidatesBotNotebook({ type: "bot-activity", botId: "our-bot" }, "our-bot")).toBe(false);
});

it("shows the local next-run time with a day when the run crosses midnight", () => {
  const now = Date.parse("2026-11-29T23:00:00");
  expect(botNotebookNextTime("2026-11-29T23:55:30", now)).toBe("23:55");
  expect(botNotebookNextTime("2026-11-30T00:10:30", now)).toBe("tomorrow 00:10");
  expect(botNotebookNextTime("invalid", now)).toBe("");
});

it("rechecks operation permission, serializes writes, and releases the lock on failure", async () => {
  const request = Promise.withResolvers<void>();
  const post = vi.fn().mockReturnValueOnce(request.promise).mockResolvedValue(undefined);
  const canOperate = vi.fn().mockReturnValue(false);
  const onPending = vi.fn();
  const onError = vi.fn();
  const lock = { pending: false };
  const input = { botId: "our-bot", post, canOperate, onPending, onError, lock };

  await runBotNotebookAction({ ...input, action: { type: "reopen", itemId: 20 } });
  expect(post).not.toHaveBeenCalled();

  canOperate.mockReturnValue(true);
  const first = runBotNotebookAction({ ...input, action: { type: "run", routineId: 10 } });
  await runBotNotebookAction({ ...input, action: { type: "handback", threadId: "t" } });
  expect(post.mock.calls).toEqual([["/bots/routine/run", { botId: "our-bot", routineId: 10 }]]);

  request.reject(new Error("That routine does not exist."));
  await first;
  expect(onError.mock.calls).toEqual([[null], ["That routine does not exist."]]);
  expect(onPending.mock.calls).toEqual([[true], [false]]);

  await runBotNotebookAction({ ...input, action: { type: "handback", threadId: "t" } });
  expect(post).toHaveBeenLastCalledWith("/bots/thread/handback", {
    botId: "our-bot",
    threadId: "t",
  });
  await runBotNotebookAction({ ...input, action: { type: "reopen", itemId: 20 } });
  expect(post).toHaveBeenLastCalledWith("/bots/item/reopen", { botId: "our-bot", itemId: 20 });
  expect(onError).toHaveBeenLastCalledWith(null);
});
