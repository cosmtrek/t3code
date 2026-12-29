import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import {
  botAttention,
  botFailureLabel,
  hasExpandableText,
  botFailureTime,
  botWorkspaceThreadState,
  isBotWorkspaceThreadDimmed,
  resolveRoutineWorkerStatus,
  routineWorkerState,
  botMemoryEntryName,
  botMemoryIndexBody,
  botWorkspaceFilePath,
  botScheduleLabel,
  formatBotWorkspaceRunDuration,
  groupBotWorkspaceDone,
  partitionBotWorkspace,
  canReopenBotItem,
  botRoutineNote,
  groupBotChat,
  botInitial,
  botRowStatus,
  botWorkThreadKeys,
  filterBotInternalThreads,
  filterBotSidebarThreads,
  isBotRowExpanded,
  isBotThreadGraduated,
  resolveBotShortcuts,
  mergeBotChat,
  mergeBotListings,
  pendingBotMessage,
  startsChatBreak,
  withPendingMessages,
  type BotChatMessage,
  type BotChatPage,
  type BotWorkspace,
  type BotWorkspaceCard,
  type BotWorkspaceThreadLiveState,
  type BotSummary,
  type BotShortcutSummary,
} from "./bots.ts";

const bot = (extra: Partial<BotSummary>) =>
  ({
    id: "b",
    name: "Bot",
    sortIndex: null,
    working: false,
    paused: false,
    lastMessage: null,
    unread: 0,
    questions: 0,
    workThreadId: null,
    memoryThreadId: null,
    ...extra,
  }) as BotSummary;

const nowMs = Date.parse("2026-12-15T10:00:00Z");
const future = "2026-12-15T11:00:00Z";
const past = "2026-12-15T09:00:00Z";

it("graduates by pin, group, or an unexpired valid snooze", () => {
  expect(isBotThreadGraduated({ pinnedAt: past }, nowMs)).toBe(true);
  expect(isBotThreadGraduated({ group: { id: "group" } }, nowMs)).toBe(true);
  expect(isBotThreadGraduated({ snoozedUntil: future }, nowMs)).toBe(true);
  expect(isBotThreadGraduated({ snoozedUntil: DateTime.makeUnsafe(future) }, nowMs)).toBe(true);
  for (const snoozedUntil of [
    null,
    past,
    DateTime.formatIso(DateTime.makeUnsafe(nowMs)),
    "invalid",
  ]) {
    expect(isBotThreadGraduated({ pinnedAt: null, group: null, snoozedUntil }, nowMs)).toBe(false);
  }
});

it("hides managed history by environment and keeps internal threads hidden even in search", () => {
  const threads = [
    { id: "work", environmentId: "local" },
    { id: "memory", environmentId: "local" },
    { id: "fork-bot-memory_cold", environmentId: "remote" },
    { id: "fork-bot_cold", environmentId: "remote", worktreePath: "/var/t3/bots/bot_1/workspace" },
    { id: "fork-bot_worker", environmentId: "local", worktreePath: "/repo" },
    { id: "done", environmentId: "local" },
    { id: "done", environmentId: "remote" },
    { id: "pinned", environmentId: "local", pinnedAt: past },
    { id: "snoozed", environmentId: "local", snoozedUntil: future },
    { id: "expired", environmentId: "local", snoozedUntil: past },
  ];
  const listings = [
    {
      environmentId: "local",
      bots: [
        bot({
          workThreadId: "work",
          memoryThreadId: "memory",
          managedThreadIds: ["done", "pinned", "snoozed", "expired", "fork-bot_worker"],
        }),
      ],
    },
  ];
  expect(filterBotSidebarThreads(threads, listings, { nowMs })).toEqual([
    threads[6],
    threads[7],
    threads[8],
  ]);
  expect(filterBotSidebarThreads(threads, listings, { nowMs, isSearching: true })).toEqual(
    threads.slice(4),
  );
  expect(filterBotSidebarThreads(threads, [], { nowMs })).toEqual(
    threads.filter((_, index) => index !== 2 && index !== 3),
  );
  expect(
    filterBotSidebarThreads(threads.slice(4), [{ environmentId: "local", bots: [bot({})] }]),
  ).toEqual(threads.slice(4));
});

const candidate = (
  threadId: string,
  fields: Partial<BotShortcutSummary> = {},
): BotShortcutSummary => ({
  threadId,
  projectId: "p",
  itemId: 1,
  routineId: null,
  follow: "attention",
  itemActive: false,
  status: "running",
  held: false,
  ...fields,
});

it("resolves live shortcuts in priority order and identifies requests outside the projects", () => {
  const shortcuts = [
    candidate("idle-active", { itemActive: true }),
    candidate("idle-done"),
    candidate("routine-finished", { routineId: 1, itemActive: true }),
    candidate("held", { routineId: 1, held: true }),
    candidate("input"),
    candidate("approval"),
    candidate("failed", { routineId: 1 }),
    candidate("working"),
    candidate("archived", { itemActive: true }),
    candidate("settled", { itemActive: true }),
    candidate("snoozed", { itemActive: true }),
    candidate("pinned", { itemActive: true }),
    candidate("grouped", { itemActive: true }),
    candidate("outside"),
    candidate("moved-in", { projectId: "other" }),
    candidate("wait"),
    candidate("outside-working", { projectId: "other" }),
    candidate("missing"),
  ];
  const shells = new Map<
    string,
    Parameters<typeof resolveBotShortcuts>[2] extends ReadonlyMap<string, infer Shell>
      ? Shell
      : never
  >([
    ["local:idle-active", { status: "completed", snoozedUntil: past }],
    ["local:idle-done", { status: "completed" }],
    ["local:routine-finished", { status: "completed" }],
    ["local:held", { status: "completed" }],
    ["local:input", { status: "running", pendingRuntimeRequest: { kind: "user_input" } }],
    ["local:approval", { hasPendingApprovals: true }],
    ["local:failed", { runtime: { status: "failed" } }],
    ["local:working", { runtime: { status: "queued" } }],
    ["local:archived", { status: "running", archivedAt: past }],
    ["local:settled", { status: "failed", settledOverride: "settled" }],
    ["local:snoozed", { status: "running", snoozedUntil: future }],
    ["local:pinned", { status: "running", pinnedAt: past }],
    ["local:grouped", { status: "running", group: { id: "group" } }],
    ["local:outside", { projectId: "other", pendingGuestMessageCount: 1 }],
    ["local:moved-in", { projectId: "p", status: "running" }],
    ["local:wait", { status: "running", blockedOnThreadWait: true }],
    ["local:outside-working", { status: "queued" }],
    ["remote:missing", { status: "running" }],
  ]);
  const options = { allowedProjectKeys: new Set(["local:p"]), nowMs };
  const result = resolveBotShortcuts({ shortcuts }, "local", shells, options);
  expect(
    result.shortcuts.map(({ threadId, status, request }) => [threadId, status, request]),
  ).toEqual([
    ["input", "attention", "input"],
    ["approval", "attention", "approval"],
    ["failed", "failed", undefined],
    ["held", "working", undefined],
    ["working", "working", undefined],
    ["moved-in", "working", undefined],
    ["wait", "working", undefined],
    ["idle-active", "idle", undefined],
  ]);
  expect(result.hasBlockedOutsideScope).toBe(true);
  expect(result.blockedOutsideScopeProjectIds).toEqual(["other"]);
  expect(result.shortcuts.find(({ threadId }) => threadId === "moved-in")?.projectId).toBe("p");
  const guest = resolveBotShortcuts({ shortcuts }, "local", shells, {
    allowedProjectKeys: new Set(["local:other"]),
    nowMs,
  }).shortcuts;
  const guestRow = botRowStatus(bot({}), null, guest);
  expect(guestRow).toEqual({ kind: "blocked", status: "request" });
  expect(botAttention(guestRow)).toBe("attention");
  expect(
    resolveBotShortcuts({ shortcuts }, "local", shells, { nowMs }).hasBlockedOutsideScope,
  ).toBe(false);
  expect(resolveBotShortcuts({}, "local", shells, options)).toEqual({
    shortcuts: [],
    hasBlockedOutsideScope: false,
    blockedOutsideScopeProjectIds: [],
  });

  const [input, approval, failed, held] = result.shortcuts;
  expect(botRowStatus(bot({ questions: 1 }), null, [input!])).toEqual({ kind: "question" });
  const attention = botRowStatus(bot({}), "failed", [approval!]);
  expect(attention).toEqual({ kind: "blocked", status: "approval" });
  expect(botAttention(attention)).toBe("attention");
  expect(botAttention(botRowStatus(bot({ unread: 2 }), null, [failed!]))).toBe("failed");
  expect(botAttention(botRowStatus(bot({ unread: 2 }), null, [held!]))).toBe("unread");
  expect(botAttention(botRowStatus(bot({}), null, [held!]))).toBe("working");
});

const said = { role: "bot", text: "hi", createdAt: "2026-11-27T10:00:00Z" } as const;

it("interleaves indexed bots and preserves environment and server order for ties", () => {
  const listings = [
    {
      environmentId: "local",
      bots: [
        bot({ id: "local-first", sortIndex: 1 }),
        bot({ id: "local-second", sortIndex: 1 }),
        bot({ id: "local-unordered" }),
      ],
    },
    {
      environmentId: "remote",
      bots: [
        bot({ id: "remote-first", sortIndex: 0 }),
        bot({ id: "remote-second", sortIndex: 1 }),
        bot({ id: "remote-unordered" }),
      ],
    },
  ];
  expect(
    mergeBotListings(listings).map(({ listing, bot }) => [listing.environmentId, bot.id]),
  ).toEqual([
    ["remote", "remote-first"],
    ["local", "local-first"],
    ["local", "local-second"],
    ["remote", "remote-second"],
    ["local", "local-unordered"],
    ["remote", "remote-unordered"],
  ]);
});

describe("mergeBotChat", () => {
  const message = (seq: number): BotChatMessage => ({
    ...said,
    id: String(seq),
    seq,
    turnRunId: null,
  });
  const page = (seqs: number[], beforeSeq: number | null): BotChatPage => ({
    chat: seqs.map(message),
    hasOlder: beforeSeq !== null,
    beforeSeq,
  });

  it("preserves older pages and messages sliding out of a continuous tail", () => {
    const tail = mergeBotChat(null, "bot", page([3, 4], 3));
    const older = mergeBotChat(tail, "bot", page([1, 2], null), true);
    const next = mergeBotChat(older, "bot", page([5, 6], 5));
    expect(next.chat.map((line) => line.seq)).toEqual([1, 2, 3, 4, 5, 6]);
    expect(next.beforeSeq).toBeNull();
    expect(next.generation).toBe(tail.generation);
  });

  it("deduplicates an overlapping tail, replaces changed messages and shares unchanged rows", () => {
    const tail = mergeBotChat(null, "bot", page([3, 4, 5], 3));
    const updated = { ...message(4), turnRunId: "run", routineMessageId: "r1" };
    const next = mergeBotChat(tail, "bot", {
      ...page([4, 5, 6], 4),
      chat: [updated, message(5), message(6)],
    });
    expect(next.chat.map((line) => line.seq)).toEqual([3, 4, 5, 6]);
    expect(next.chat[1]).toBe(updated);
    expect(next.chat[2]).toBe(tail.chat[2]);
    expect(next.beforeSeq).toBe(3);
    const routineCleared = { ...message(4), turnRunId: "run" };
    const afterClear = mergeBotChat(next, "bot", {
      ...page([4, 5, 6], 4),
      chat: [routineCleared, message(5), message(6)],
    });
    expect(afterClear.chat[1]).toBe(routineCleared);
  });

  it.each([
    { key: "env:bot", seqs: [7, 8], reason: "the tail skips past the known chat" },
    { key: "env:other", seqs: [3, 4], reason: "the bot changes" },
    { key: "other:bot", seqs: [3, 4], reason: "the environment changes" },
  ])("resets history when $reason", ({ key, seqs }) => {
    const tail = mergeBotChat(null, "env:bot", page([3, 4], 3));
    const older = mergeBotChat(tail, "env:bot", page([1, 2], null), true);
    const replacement = page(seqs, seqs[0] ?? null);
    const next = mergeBotChat(older, key, replacement);
    expect(next.chat).toBe(replacement.chat);
    expect(next.beforeSeq).toBe(replacement.beforeSeq);
    expect(next.generation).toBeGreaterThan(older.generation);
  });

  it("replaces the chat and suppresses history for servers without paging fields or sequences", () => {
    const paged = mergeBotChat(null, "bot", page([3, 4], 3));
    const chat = [{ ...said, id: "5", turnRunId: null }];
    expect(mergeBotChat(paged, "bot", { chat })).toMatchObject({ chat, beforeSeq: null });
    expect(mergeBotChat(paged, "bot", { chat, hasOlder: true, beforeSeq: 5 })).toMatchObject({
      chat,
      beforeSeq: null,
    });
  });

  it("recomputes groups while preserving the visible failure key on prepend", () => {
    const failure = (seq: number) => ({
      ...message(seq),
      role: "error" as const,
      text: "The turn ended: failed.",
    });
    const tail = mergeBotChat(null, "bot", { chat: [failure(3)], hasOlder: true, beforeSeq: 3 });
    const older = mergeBotChat(
      tail,
      "bot",
      { chat: [failure(2)], hasOlder: false, beforeSeq: null },
      true,
    );
    expect(groupBotChat(tail.chat, "last")).toMatchObject([{ kind: "failure", id: "3", count: 1 }]);
    expect(groupBotChat(older.chat, "last")).toMatchObject([
      { kind: "failure", id: "3", count: 2 },
    ]);
  });
});

it("derives an initial from the first non-space character", () => {
  expect(botInitial("  release watcher")).toBe("R");
  expect(botInitial("🐈 tracker")).toBe("🐈");
  expect(botInitial("  ")).toBe("?");
});

describe("botRowStatus", () => {
  it("shows the most pressing status", () => {
    const busy = bot({ questions: 1, unread: 2, working: true, paused: true, lastMessage: said });
    expect(botRowStatus(busy, "approval")).toEqual({ kind: "question" });
    expect(botRowStatus({ ...busy, questions: 0 }, "approval")).toEqual({
      kind: "blocked",
      status: "approval",
    });
    expect(botRowStatus({ ...busy, questions: 0 }, null)).toEqual({ kind: "unread", count: 2 });
    expect(botRowStatus({ ...busy, questions: 0, unread: 0 }, null)).toEqual({ kind: "working" });
    expect(botRowStatus(bot({ paused: true, lastMessage: said }), null)).toEqual({
      kind: "paused",
    });
    expect(botRowStatus(bot({ lastMessage: said }), null)).toEqual({
      kind: "age",
      at: said.createdAt,
    });
    expect(botRowStatus(bot({}), null)).toEqual({ kind: "none" });
  });
});

describe("botAttention", () => {
  it("ranks a failed work thread apart from one waiting on the user", () => {
    expect(botAttention({ kind: "blocked", status: "failed" })).toBe("failed");
    expect(botAttention({ kind: "blocked", status: "input" })).toBe("attention");
    expect(botAttention({ kind: "question" })).toBe("attention");
    expect(botAttention({ kind: "paused" })).toBeNull();
  });
});

describe("isBotRowExpanded", () => {
  it("expands working, blocked, question, and error rows while keeping quiet, unread, and paused rows compact", () => {
    expect(isBotRowExpanded({ kind: "question" })).toBe(true);
    expect(isBotRowExpanded({ kind: "blocked", status: "approval" })).toBe(true);
    expect(isBotRowExpanded({ kind: "blocked", status: "failed" })).toBe(true);
    expect(isBotRowExpanded({ kind: "working" })).toBe(true);
    expect(isBotRowExpanded({ kind: "unread", count: 3 }, "error")).toBe(true);
    expect(isBotRowExpanded({ kind: "age", at: said.createdAt }, "error")).toBe(true);
    expect(isBotRowExpanded({ kind: "unread", count: 3 }, "bot")).toBe(false);
    expect(isBotRowExpanded({ kind: "age", at: said.createdAt }, "user")).toBe(false);
    expect(isBotRowExpanded({ kind: "none" }, null)).toBe(false);
    expect(isBotRowExpanded({ kind: "paused" }, "error")).toBe(false);
  });
});

describe("botWorkThreadKeys", () => {
  it("keys each bot's own thread by environment", () => {
    const listings = [
      { environmentId: "e1", bots: [bot({ workThreadId: "t1", memoryThreadId: "m1" }), bot({})] },
      { environmentId: "e2", bots: [bot({ workThreadId: "t2" })] },
    ];
    expect(botWorkThreadKeys(listings)).toEqual(["e1:t1", "e1:m1", "e2:t2"]);
  });
});

describe("filterBotInternalThreads", () => {
  it("hides bot work and memory threads by shell traits without hiding bot-spawned project threads", () => {
    const kept = [
      // Visible sub-threads started by a bot share `fork-bot_` but run in a project repo.
      { environmentId: "e1", id: "fork-bot_root", worktreePath: null },
      { environmentId: "e1", id: "fork-bot_wt", worktreePath: "/data/repos/app-worktree" },
      {
        environmentId: "e1",
        id: "thread_user",
        worktreePath: "/root/.t3/userdata/bots/bot_abc/workspace",
      },
    ];
    const hidden = [
      {
        environmentId: "e1",
        id: "fork-bot_work",
        worktreePath: "/root/.t3/userdata/bots/bot_abc/workspace",
      },
      {
        environmentId: "e1",
        id: "fork-bot_win_mem",
        worktreePath: "C:\\Users\\me\\.t3\\bots\\bot_abc\\workspace\\memory\\",
      },
      { environmentId: "e1", id: "fork-bot-memory_mem", worktreePath: null },
    ];
    expect(filterBotInternalThreads([...kept, ...hidden], "")).toEqual(kept);
  });

  it("combines fallback traits with loaded keys and preserves array identity when untouched", () => {
    const visible = {
      environmentId: "e1",
      id: "fork-bot_visible",
      worktreePath: "/data/repos/project",
    };
    const work = {
      environmentId: "e1",
      id: "fork-bot_work",
      worktreePath: "/state/bots/bot_1/workspace",
    };
    const memory = { environmentId: "e1", id: "fork-bot-memory_mem", worktreePath: null };
    const legacy = { environmentId: "e1", id: "legacy-work", worktreePath: null };

    const onlyVisible = [visible];
    expect(filterBotInternalThreads(onlyVisible, "")).toBe(onlyVisible);
    expect(filterBotInternalThreads([visible, work, memory, legacy], "")).toEqual([
      visible,
      legacy,
    ]);
    expect(filterBotInternalThreads([visible, work, memory, legacy], "e1:legacy-work")).toEqual([
      visible,
    ]);
  });
});

describe("startsChatBreak", () => {
  const at = (role: "user" | "bot" | "error", createdAt: string) => ({ role, createdAt });

  it("marks each later post the bot makes without the user writing in between", () => {
    const chat = [
      at("user", "2026-11-28T06:46:05Z"),
      at("bot", "2026-11-28T06:46:24Z"),
      at("bot", "2026-11-28T06:49:02Z"),
      at("bot", "2026-11-28T06:51:16Z"),
    ];
    expect(chat.map((message, index) => startsChatBreak(chat[index - 1], message))).toEqual([
      false,
      false,
      true,
      true,
    ]);
  });

  it("keeps posts made together as one", () => {
    expect(
      startsChatBreak(at("bot", "2026-11-28T06:46:24.000Z"), at("bot", "2026-11-28T06:46:24.004Z")),
    ).toBe(false);
  });

  it("marks a long gap or a new day even in an exchange", () => {
    expect(
      startsChatBreak(at("bot", "2026-11-28T06:00:00Z"), at("user", "2026-11-28T06:30:00Z")),
    ).toBe(true);
    const utcDay = new Intl.DateTimeFormat("en-CA", { timeZone: "UTC" }).format;
    const evening = at("bot", "2026-11-27T23:58:00Z");
    const morning = at("user", "2026-11-28T00:01:00Z");
    expect(startsChatBreak(evening, morning, utcDay)).toBe(true);
    expect(
      startsChatBreak(at("user", "2026-11-28T06:00:00Z"), at("bot", "2026-11-28T06:02:00Z")),
    ).toBe(false);
  });
});

describe("withPendingMessages", () => {
  const line = (id: string, text: string, role: BotChatMessage["role"] = "user") =>
    ({ id, role, text, createdAt: "2026-11-27T10:00:00Z", turnRunId: null }) as BotChatMessage;
  const before = [line("m1", "hello"), line("m2", "hi", "bot")];

  it("shows a sent message until a read carries the server's copy", () => {
    const sent = pendingBotMessage(" hello ");
    expect(withPendingMessages(before, [sent]).map((m) => m.id)).toEqual(["m1", "m2", sent.key]);
    const read = [...before, line("m3", "hello")];
    expect(withPendingMessages(read, [sent]).at(-1)?.id).toBe(sent.key);
    expect(withPendingMessages(read, [{ ...sent, messageId: "m3" }])).toBe(read);
  });

  it("matches identical sends by id even when the second send arrives first", () => {
    const first = { ...pendingBotMessage(""), messageId: "m4" };
    const second = { ...pendingBotMessage(""), messageId: "m3" };
    const read = [...before, line("m3", "")];
    expect(withPendingMessages(read, [first, second]).map((m) => m.id)).toEqual([
      "m1",
      "m2",
      "m3",
      first.key,
    ]);
  });

  it("keeps a failed send in view", () => {
    const failed = { ...pendingBotMessage("hello"), failed: true };
    const read = [...before, line("m3", "hello")];
    expect(withPendingMessages(read, [failed]).at(-1)?.pending).toBe(failed);
  });
});

it("groups turn endings and folds only consecutive matching cards", () => {
  const messages: BotChatMessage[] = [
    "The turn ended: failed.",
    "The turn ended: failed.",
    "Could not start the turn.",
    "Could not start the turn.",
    "The turn ended: failed.",
    "The turn ended without a reply.",
    "The turn ended: interrupted.",
  ].map((text, index) => ({
    id: String(index),
    role: "error",
    text,
    createdAt: `2026-11-29T20:0${index}:00.000Z`,
    turnRunId: null,
  }));
  const rows = groupBotChat(messages);
  expect(rows).toEqual(
    [
      [0, 1],
      [2, 3],
      [4, 4],
      [5, 5],
      [6, 6],
    ].map(([first, last]) => ({
      kind: "failure",
      id: messages[first!]!.id,
      label:
        first === 0 || first === 4
          ? "Turn failed"
          : first === 6
            ? "Turn interrupted"
            : messages[first!]!.text,
      tone: first === 6 ? "muted" : "error",
      icon: first === 6 ? "stop" : "error",
      start: messages[first!]!.createdAt,
      end: messages[last!]!.createdAt,
      count: last! - first! + 1,
    })),
  );
  expect(
    rows.map((row) => row.kind === "failure" && botFailureLabel(row.label, row.count)),
  ).toEqual([
    "Turn failed ×2",
    "Could not start the turn. ×2",
    "Turn failed",
    "The turn ended without a reply.",
    "Turn interrupted",
  ]);
});

it("offers ending card disclosure only for details or a long title", () => {
  expect(hasExpandableText("Turn cancelled", undefined)).toBe(false);
  expect(hasExpandableText("Turn failed", undefined)).toBe(false);
  expect(hasExpandableText("Interrupted by server restart", undefined)).toBe(false);
  expect(hasExpandableText("Turn failed", "Provider disconnected")).toBe(true);
  expect(hasExpandableText("x".repeat(48), undefined)).toBe(false);
  expect(hasExpandableText("x".repeat(49), undefined)).toBe(true);
});

it("normalizes structured endings and keeps different failure details in separate rows", () => {
  const make = (id: string, detail: string): BotChatMessage => ({
    id,
    text: "Turn failed",
    role: "error",
    createdAt: `2026-12-20T10:0${id}:00Z`,
    turnRunId: "run",
    event: { kind: "turn-ended", status: "failed", detail },
  });
  const a = make("1", "Timeout");
  const b = make("2", "Timeout");
  const c = make("3", "Disconnected");
  const restart: BotChatMessage = {
    ...make("4", ""),
    role: "event",
    text: "Interrupted by server restart",
    event: { kind: "turn-ended", status: "cancelled", reason: "server-restart", replied: true },
  };
  expect(groupBotChat([b, c, restart], "last")[0]).toMatchObject({ id: b.id, count: 1 });
  expect(groupBotChat([a, b, c, restart], "last")).toMatchObject([
    {
      id: b.id,
      count: 2,
      label: "Turn failed",
      tone: "error",
      detail: "Timeout",
      start: a.createdAt,
      end: b.createdAt,
    },
    { id: c.id, count: 1, detail: "Disconnected" },
    { id: restart.id, tone: "muted", icon: "restart", label: "Interrupted by server restart" },
  ]);
});

it("shows a routine run as one row and folds back-to-back quiet runs", () => {
  const line = (id: string, role: BotChatMessage["role"], text: string, hour: number) =>
    ({
      id,
      role,
      text,
      createdAt: `2026-11-29T${String(10 + hour).padStart(2, "0")}:20:00Z`,
      turnRunId: null,
    }) satisfies BotChatMessage;
  const fired = (id: string, hour: number, how = "triggered") =>
    line(id, "event", `Routine "Check "PRs"" ${how}`, hour);
  const quiet = (id: string, hour: number) => line(id, "event", "Nothing new to report", hour);
  const reply = line("b1", "bot", "Two PRs wait.", 4);
  const secondReply = line("b2", "bot", "One is blocked.", 5);
  const other = line("o1", "event", "Paused", 6);
  const standalone = line("b3", "bot", "I am ready.", 6);
  const user = line("u1", "user", "Thanks", 7);
  const laterReply = line("b4", "bot", "Anytime.", 7);
  const failed = line("err", "error", "Could not start the turn.", 7);
  const afterError = line("b5", "bot", "Recovered.", 8);
  const messages = [
    fired("r1", 0),
    quiet("q1", 0),
    fired("r2", 1),
    quiet("q2", 1),
    fired("r3", 2, "run by hand"),
    quiet("q3", 2),
    fired("r4", 4),
    reply,
    secondReply,
    other,
    standalone,
    fired("r5", 6),
    user,
    laterReply,
    fired("r6", 7),
    failed,
    afterError,
  ];
  const routine = { kind: "routine", title: 'Check "PRs"' };
  expect(groupBotChat(messages, "last")).toEqual([
    {
      ...routine,
      id: "r2",
      manual: false,
      quiet: true,
      start: messages[0]!.createdAt,
      end: messages[2]!.createdAt,
      count: 2,
      reports: [],
    },
    {
      ...routine,
      id: "r3",
      reports: [],
      manual: true,
      quiet: true,
      start: messages[4]!.createdAt,
      end: messages[4]!.createdAt,
      count: 1,
    },
    {
      ...routine,
      id: "r4",
      reports: [reply, secondReply],
      manual: false,
      quiet: false,
      start: messages[6]!.createdAt,
      end: messages[6]!.createdAt,
      count: 1,
    },
    { kind: "event", id: "o1", text: "Paused", createdAt: other.createdAt },
    { kind: "message", message: standalone, timeBreak: false },
    {
      ...routine,
      id: "r5",
      manual: false,
      quiet: false,
      count: 1,
      reports: [],
      start: standalone.createdAt,
      end: standalone.createdAt,
    },
    { kind: "message", message: user, timeBreak: true },
    { kind: "message", message: laterReply, timeBreak: false },
    {
      ...routine,
      id: "r6",
      manual: false,
      quiet: false,
      count: 1,
      reports: [],
      start: failed.createdAt,
      end: failed.createdAt,
    },
    {
      kind: "failure",
      id: failed.id,
      label: failed.text,
      tone: "error",
      icon: "error",
      count: 1,
      start: failed.createdAt,
      end: failed.createdAt,
    },
    { kind: "message", message: afterError, timeBreak: true },
  ]);
  expect(groupBotChat(messages.slice(2, 9), "last")).toMatchObject([
    { kind: "routine", id: "r2", count: 1 },
    { kind: "routine", id: "r3" },
    { kind: "routine", id: "r4", reports: [reply, secondReply] },
  ]);
  const [folded, byHand, answered] = groupBotChat(messages);
  expect([folded, byHand, answered].map((row) => row && botRoutineNote(row))).toEqual([
    "Nothing new ×2",
    "By hand, nothing new",
    null,
  ]);
});

it("keeps an interleaved reply out of a newly queued or assigned routine card", () => {
  const user = { ...said, role: "user", id: "u", turnRunId: "A" } as const;
  const routine = {
    ...said,
    role: "event",
    id: "first",
    text: 'Routine "First" triggered',
    turnRunId: "B",
    event: { kind: "routine" },
  } as const;
  const reply = { ...said, id: "reply", text: "Answer", turnRunId: "A" } as const;
  const secondRoutine = { ...routine, id: "second", text: 'Routine "Second" triggered' };
  const report = { ...said, id: "report", text: "Report", turnRunId: "B" } as const;
  expect(groupBotChat([user, { ...routine, turnRunId: null }, reply])).toMatchObject([
    { kind: "message", message: user },
    { kind: "routine", reports: [] },
    { kind: "message", message: reply },
  ]);
  expect(groupBotChat([user, routine, reply, secondRoutine, report], "last")).toMatchObject([
    { kind: "message", message: user },
    { kind: "routine", id: routine.id, reports: [] },
    { kind: "message", message: reply },
    { kind: "routine", id: secondRoutine.id, reports: [report] },
  ]);
  expect(groupBotChat([routine, { ...report, turnAnswersUser: true }])).toMatchObject([
    { kind: "routine", reports: [] },
    { kind: "message", message: report },
  ]);
  const mixedUser = { ...user, turnRunId: "B" };
  expect(groupBotChat([routine, mixedUser, report])).toMatchObject([
    { kind: "routine", reports: [] },
    { kind: "message", message: mixedUser },
    { kind: "message", message: report },
  ]);
});

it("merges routine thread wakeup replies and quiet markers across turns via routineMessageId", () => {
  const routine1: BotChatMessage = {
    ...said,
    id: "r1",
    role: "event",
    text: 'Routine "Daily digest" triggered',
    createdAt: "2026-11-29T09:00:00Z",
    turnRunId: "run1",
    event: { kind: "routine" },
  };
  const user: BotChatMessage = {
    ...said,
    id: "u1",
    role: "user",
    text: "Check disk",
    createdAt: "2026-11-29T09:01:00Z",
    turnRunId: "runUser",
  };
  const userReply: BotChatMessage = {
    ...said,
    id: "bUser",
    role: "bot",
    text: "Disk is healthy.",
    createdAt: "2026-11-29T09:01:10Z",
    turnRunId: "runUser",
    turnAnswersUser: true,
  };
  const wakeupReport: BotChatMessage = {
    ...said,
    id: "b2",
    role: "bot",
    text: "Here is today's digest.",
    createdAt: "2026-11-29T09:02:00Z",
    turnRunId: "run2",
    routineMessageId: "r1",
  };
  // Merges the later wakeup turn's reply into the routine card without swallowing interleaved user chat.
  expect(groupBotChat([routine1, user, userReply, wakeupReport], "last")).toMatchObject([
    { kind: "routine", id: "r1", title: "Daily digest", quiet: false, reports: [wakeupReport] },
    { kind: "message", message: user },
    { kind: "message", message: userReply },
  ]);

  // A wakeup reply cancels an earlier quiet marker for the same routine firing.
  const quiet1: BotChatMessage = {
    ...said,
    id: "q1",
    role: "event",
    text: "Nothing new to report",
    createdAt: "2026-11-29T09:00:05Z",
    turnRunId: "run1",
    routineMessageId: "r1",
    event: { kind: "routine-quiet" },
  };
  expect(groupBotChat([routine1, quiet1, wakeupReport], "last")).toMatchObject([
    { kind: "routine", id: "r1", quiet: false, reports: [wakeupReport] },
  ]);

  // Consecutive async routines that finish quiet on later turns fold together.
  const quietRun2: BotChatMessage = {
    ...quiet1,
    id: "q2",
    turnRunId: "run2",
    routineMessageId: "r1",
  };
  const routine2: BotChatMessage = {
    ...routine1,
    id: "r2",
    createdAt: "2026-11-29T10:00:00Z",
    turnRunId: "run3",
  };
  const quietRun4: BotChatMessage = {
    ...quiet1,
    id: "q4",
    turnRunId: "run4",
    routineMessageId: "r2",
  };
  expect(groupBotChat([routine1, quietRun2, routine2, quietRun4], "last")).toMatchObject([
    {
      kind: "routine",
      id: "r2",
      title: "Daily digest",
      quiet: true,
      count: 2,
      start: routine1.createdAt,
      end: routine2.createdAt,
      reports: [],
    },
  ]);

  const worker = {
    threadId: "worker",
    title: "First run",
    updatedAt: routine1.createdAt,
    runId: "old",
    status: "completed",
  };
  const latest = { ...worker, title: "Second run", runId: "new", updatedAt: routine2.createdAt };
  const first = {
    ...routine1,
    event: { kind: "routine" as const, routineId: 1, workers: [worker] },
  };
  const second = {
    ...routine2,
    event: { kind: "routine" as const, routineId: 1, workers: [latest] },
  };
  expect(groupBotChat([first, quietRun2, second, quietRun4], "last")).toMatchObject([
    { kind: "routine", id: second.id, routineId: 1, workers: [latest], count: 2 },
  ]);
  expect(
    groupBotChat(
      [first, quietRun2, { ...second, event: { ...second.event, routineId: 2 } }, quietRun4],
      "last",
    ),
  ).toHaveLength(2);

  // A wakeup turn that also answers a user message keeps its reply in the main chat.
  expect(
    groupBotChat([routine1, { ...wakeupReport, turnAnswersUser: true }], "last"),
  ).toMatchObject([
    { kind: "routine", id: "r1", quiet: false, reports: [] },
    { kind: "message", message: { id: "b2" } },
  ]);

  // When the trigger event scrolled off the loaded page, the reply stays visible until prepended.
  const newerPage = mergeBotChat(null, "bot", {
    chat: [
      { ...user, seq: 2 },
      { ...userReply, seq: 3 },
      { ...wakeupReport, seq: 4 },
    ],
    hasOlder: true,
    beforeSeq: 2,
  });
  expect(groupBotChat(newerPage.chat, "last")).toMatchObject([
    { kind: "message", message: { id: "u1" } },
    { kind: "message", message: { id: "bUser" } },
    { kind: "message", message: { id: "b2" } },
  ]);
  const withOlder = mergeBotChat(
    newerPage,
    "bot",
    { chat: [{ ...routine1, seq: 1 }], hasOlder: false, beforeSeq: null },
    true,
  );
  expect(groupBotChat(withOlder.chat, "last")).toMatchObject([
    { kind: "routine", id: "r1", title: "Daily digest", quiet: false, reports: [{ id: "b2" }] },
    { kind: "message", message: { id: "u1" } },
    { kind: "message", message: { id: "bUser" } },
  ]);

  // Explicit `routineMessageId: null` keeps a mixed-turn reply in main chat even when a fresh
  // routine trigger shares the same `turnRunId`.
  const mixedRoutineReply: BotChatMessage = {
    ...said,
    id: "mixed-reply",
    role: "bot",
    text: "Handled both the item and routine.",
    createdAt: "2026-11-29T09:00:10Z",
    turnRunId: "run1",
    routineMessageId: null,
  };
  expect(groupBotChat([routine1, mixedRoutineReply], "last")).toMatchObject([
    { kind: "routine", id: "r1", quiet: false, reports: [] },
    { kind: "message", message: mixedRoutineReply },
  ]);
});

it("includes a second date only when failures cross local midnight", () => {
  const first = "2026-11-29T20:21:00Z";
  const second = "2026-11-29T20:31:00Z";
  const following = "2026-11-30T20:31:00Z";
  const clock = (iso: string) => iso.slice(11, 16);
  const full = (iso: string) => `${iso.slice(8, 10)} Nov ${clock(iso)}`;
  const utcDay = (epochMs: number) => String(Math.floor(epochMs / 86_400_000));
  expect(botFailureTime(first, first, full, clock, utcDay)).toBe("29 Nov 20:21");
  expect(botFailureTime(first, second, full, clock, utcDay)).toBe("29 Nov 20:21–20:31");
  expect(botFailureTime(first, following, full, clock, utcDay)).toBe("29 Nov 20:21–30 Nov 20:31");
});

describe("Workspace", () => {
  it("cards open items and live loose threads as Active, the rest as Done, newest first", () => {
    const item = (
      id: number,
      status: BotWorkspace["items"][number]["status"],
      setAside = false,
      updatedAt: string = said.createdAt,
    ) => ({
      id,
      status,
      setAside,
      title: String(id),
      note: "",
      updatedAt,
    });
    const thread = (
      threadId: string,
      itemId: number | null,
      status: string,
      takenOver = false,
    ) => ({
      threadId,
      itemId,
      status,
      takenOver,
      title: null,
      createdAt: said.createdAt,
      follow: "now" as const,
    });
    const waiting = item(1, "waiting");
    const aside = item(2, "open", true, "2026-11-29T12:00:00Z");
    const doneEarlier = item(3, "done", false, "2026-11-29T11:00:00Z");
    const doneAside = item(4, "done", true, "2026-11-29T10:00:00Z");
    const doneLater = item(5, "done", false, "2026-11-29T13:00:00Z");
    const followUp = { ...doneEarlier, followUp: { delegationId: "d" } };
    const linked = thread("a", 1, "starting");
    const owned = thread("b", 1, "completed", true);
    const unlinked = thread("c", null, "waiting");
    const stopped = thread("d", 1, "failed");
    const finished = thread("e", null, "completed");
    expect(
      partitionBotWorkspace({
        items: [waiting, doneEarlier, aside, doneAside, doneLater],
        threads: [
          linked,
          owned,
          unlinked,
          stopped,
          finished,
          thread("f", 2, "running"),
          thread("g", 3, "completed"),
          thread("h", 99, "queued"),
          thread("i", 5, "completed"),
          thread("j", 5, "failed"),
        ],
        routines: [],
      }),
    ).toEqual({
      active: [
        { kind: "item", item: waiting, status: "in-progress", threads: [stopped, owned, linked] },
        { kind: "thread", thread: unlinked },
      ],
      needsYou: [],
      ready: [],
      working: [
        { kind: "item", item: waiting, status: "in-progress", threads: [stopped, owned, linked] },
        { kind: "thread", thread: unlinked },
      ],
      routines: [],
      done: [
        {
          kind: "item",
          item: doneLater,
          threads: [thread("j", 5, "failed"), thread("i", 5, "completed")],
        },
        { kind: "item", item: aside, threads: [thread("f", 2, "running")] },
        { kind: "item", item: doneEarlier, threads: [thread("g", 3, "completed")] },
        { kind: "item", item: doneAside, threads: [] },
        { kind: "thread", thread: finished },
      ],
    });
    expect(
      [doneLater, aside, followUp, { ...followUp, status: "open" as const }].map(canReopenBotItem),
    ).toEqual([true, true, false, true]);
    expect([linked, owned, stopped].map(({ status }) => botWorkspaceThreadState(status))).toEqual([
      "active",
      "finished",
      "stopped",
    ]);
  });

  it("orders active work by live needs and activity before recency", () => {
    const at = (day: number) => `2026-11-${day}T10:00:00Z`;
    const items = Array.from({ length: 7 }, (_, index) => ({
      id: index + 1,
      title: `Item ${index + 1}`,
      note: "",
      status: index === 0 || index === 2 || index === 4 ? ("waiting" as const) : ("open" as const),
      updatedAt: at(index + 10),
      setAside: index === 6,
    }));
    const thread = (threadId: string, itemId: number | null, status: string) => ({
      threadId,
      itemId,
      status,
      takenOver: false,
      title: threadId,
      createdAt: at(10),
      follow: "now" as const,
    });
    const live = (status: BotWorkspaceThreadLiveState["status"], updatedAt = at(10)) => ({
      status,
      startedAt: null,
      updatedAt,
    });
    const { active, needsYou, ready, working, routines, done } = partitionBotWorkspace(
      {
        items,
        threads: [
          thread("also-running", 1, "running"),
          thread("approval", 1, "completed"),
          thread("input", 2, "running"),
          thread("working", 3, "completed"),
          thread("fallback", 4, "running"),
          thread("ready", 5, "running"),
          thread("failed", 6, "running"),
          thread("aside", 7, "running"),
          { ...thread("routine", null, "completed"), routineId: 5 },
          { ...thread("routine-input", null, "completed"), routineId: 5 },
          { ...thread("routine-takeover", null, "completed"), routineId: 5, takenOver: true },
          { ...thread("routine-finished", null, "completed"), routineId: 5 },
          { ...thread("removed-routine-finished", null, "completed"), routineId: 99 },
          { ...thread("handback", null, "completed"), takenOver: true, routineId: 99 },
          thread("stale", null, "running"),
        ],
        routines: [
          {
            id: 5,
            title: "Daily review",
            prompt: "",
            schedule: { type: "every", minutes: 60 },
            nextDueAt: null,
          },
        ],
      },
      new Map([
        ["approval", live("approval")],
        ["input", live("input")],
        ["working", live("working")],
        ["ready", live("ready")],
        ["failed", live("failed")],
        ["aside", live("approval")],
        ["routine", live("working", at(14))],
        ["routine-input", live("input")],
        ["stale", live("ready")],
      ]),
    );
    expect(
      active.map((card) =>
        card.kind === "item"
          ? [card.item.id, card.status]
          : [card.thread.threadId, card.routineTitle],
      ),
    ).toEqual([
      [2, "needs-you"],
      [1, "needs-you"],
      [4, "in-progress"],
      [3, "in-progress"],
      [5, "waiting"],
      [6, undefined],
      ["handback", undefined],
    ]);
    expect(
      needsYou.map((card) =>
        card.kind === "item"
          ? [card.item.id, card.attentionKind]
          : [card.thread.threadId, card.attentionKind],
      ),
    ).toEqual([
      [2, "input"],
      [1, "approval"],
    ]);
    expect(
      ready.map((card) => (card.kind === "item" ? card.item.id : card.thread.threadId)),
    ).toEqual([5, 6, "handback"]);
    expect(
      working.map((card) => (card.kind === "item" ? card.item.id : card.thread.threadId)),
    ).toEqual([4, 3]);
    expect(
      routines.map(({ routine, threads }) => [routine.id, threads.map((t) => t.threadId)]),
    ).toEqual([[5, ["routine-takeover", "routine-input", "routine"]]]);
    expect(done).toMatchObject([
      { kind: "item", item: { id: 7 } },
      { kind: "thread", thread: { threadId: "stale" } },
      { kind: "thread", thread: { threadId: "removed-routine-finished" } },
      {
        kind: "thread",
        thread: { threadId: "routine-finished" },
        routineTitle: "Daily review",
      },
    ]);
    expect(done[2]).not.toHaveProperty("routineTitle");
  });

  it("groups Done by local midnight and a rolling seven-day boundary using the sort time", () => {
    const timeZone = DateTime.zoneMakeLocal();
    const localEpoch = (time: string) =>
      DateTime.toEpochMillis(
        DateTime.makeZonedUnsafe(`${time}Z`, { timeZone, adjustForTimeZone: true }),
      );
    const now = localEpoch("2026-11-04T12:30:00");
    const midnight = localEpoch("2026-11-04T00:00:00");
    const weekAgo = localEpoch("2026-10-28T12:30:00");
    const threadCard = (threadId: string, time: number): BotWorkspaceCard => ({
      kind: "thread",
      thread: {
        threadId,
        itemId: null,
        status: "completed",
        takenOver: false,
        title: null,
        createdAt: DateTime.formatIso(DateTime.makeUnsafe(time)),
        follow: "now",
      },
    });
    const today: BotWorkspaceCard = {
      kind: "item",
      item: {
        id: 1,
        title: "Today",
        status: "done",
        note: "",
        setAside: false,
        updatedAt: DateTime.formatIso(DateTime.makeUnsafe(midnight)),
      },
      threads: [],
    };
    const beforeMidnight = threadCard("before midnight", midnight - 1);
    const weekBoundary = threadCard("week boundary", weekAgo);
    const older = threadCard("before week boundary", weekAgo - 1);
    expect(groupBotWorkspaceDone([today, beforeMidnight, weekBoundary, older], now)).toEqual([
      { title: "Today", cards: [today] },
      { title: "This week", cards: [beforeMidnight, weekBoundary] },
      { title: "Older", cards: [older] },
    ]);
    expect(groupBotWorkspaceDone([older], now)).toEqual([{ title: "Older", cards: [older] }]);
  });

  it("formats elapsed run time at minute precision", () => {
    const start = "2026-11-29T10:00:30Z";
    expect(formatBotWorkspaceRunDuration(start, Date.parse("2026-11-29T10:00:00Z"))).toBe("0m");
    expect(formatBotWorkspaceRunDuration(start, Date.parse("2026-11-29T10:26:00Z"))).toBe("25m");
    expect(formatBotWorkspaceRunDuration(start, Date.parse("2026-11-29T11:26:00Z"))).toBe("1h 25m");
  });

  it("formats cron, interval, and daily schedules, including legacy daily data", () => {
    expect(botScheduleLabel({ type: "cron", expression: "*/5 * * * *" })).toBe("Cron */5 * * * *");
    expect(botScheduleLabel({ type: "every", minutes: 90 })).toBe("Every 90 min");
    for (const weekdays of [[], [1, 2, 3, 4, 5, 6, 7]]) {
      expect(botScheduleLabel({ type: "daily", time: "09:00", weekdays })).toBe("Daily 09:00");
    }
    expect(botScheduleLabel({ type: "daily", time: "09:00" })).toBe("Daily 09:00");
    expect(botScheduleLabel({ type: "daily", time: "09:00", weekdays: [1, 5, 7] })).toBe(
      "Mon, Fri, Sun 09:00",
    );
  });

  it("encodes a note's bot and file name while preserving the server's kind", () => {
    expect(botWorkspaceFilePath("bot/one", "shared-skill", "my skill & tools")).toBe(
      "/bots/file?botId=bot%2Fone&kind=shared-skill&name=my%20skill%20%26%20tools",
    );
    expect(botWorkspaceFilePath("bot/one", "memory", "Run book.md")).toBe(
      "/bots/file?botId=bot%2Fone&kind=memory&name=Run%20book.md",
    );
    expect(botMemoryEntryName("Run book.md")).toBe("Run book.md");
    for (const path of [
      null,
      "MEMORY.md",
      "../other.md",
      "nested/other.md",
      ".hidden.md",
      "image.png",
    ]) {
      expect(botMemoryEntryName(path)).toBeNull();
    }
  });

  it("normalizes routine worker states consistently across clients", () => {
    expect(routineWorkerState("running")).toBe("active");
    expect(routineWorkerState("completed")).toBe("ready");
    expect(routineWorkerState("failed")).toBe("stopped");
    expect(routineWorkerState("rolled_back")).toBe("stopped");
    expect(botWorkspaceThreadState("rolled_back")).toBe("stopped");
    expect(
      resolveRoutineWorkerStatus("completed", {
        status: "failed",
        startedAt: null,
        updatedAt: nowMs.toString(),
      }),
    ).toBe("failed");
    expect(resolveRoutineWorkerStatus("completed", null)).toBe("ready");
    expect(
      resolveRoutineWorkerStatus("failed", {
        status: "ready",
        startedAt: null,
        updatedAt: nowMs.toString(),
      }),
    ).toBe("stopped");
    expect(
      resolveRoutineWorkerStatus("rolled_back", {
        status: "working",
        startedAt: nowMs.toString(),
        updatedAt: nowMs.toString(),
      }),
    ).toBe("working");
    expect(isBotWorkspaceThreadDimmed("ready")).toBe(true);
    expect(isBotWorkspaceThreadDimmed("finished")).toBe(true);
    expect(isBotWorkspaceThreadDimmed("stopped")).toBe(false);
    expect(isBotWorkspaceThreadDimmed("failed")).toBe(false);
    expect(isBotWorkspaceThreadDimmed("approval")).toBe(false);
  });

  it("drops only the memory index's leading heading", () => {
    expect(
      botMemoryIndexBody(
        "# Memory\n\n<!-- Generated by T3 Code -->\n\n## User\n\n- [A](a.md) — B\n",
      ),
    ).toBe("<!-- Generated by T3 Code -->\n\n## User\n\n- [A](a.md) — B\n");
    expect(botMemoryIndexBody("## User\n\n- [A](a.md)\n")).toBe("## User\n\n- [A](a.md)\n");
  });
});
