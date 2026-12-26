// oxlint-disable effecttsgo/global-date, effecttsgo/node-builtin-import -- Packets render plain Dates; the inputs are fixed instants.
import * as NodeChildProcess from "node:child_process";
import { describe, expect, it } from "@effect/vitest";

import { EnvironmentId, MessageId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { PROVIDER_SEND_TURN_MAX_INPUT_CHARS } from "@t3tools/contracts/chatAttachment";
import { serializeAssistantCitation } from "@t3tools/shared/assistantCitations";

import {
  buildPacket,
  buildWorkerMessage,
  chatPreview,
  followUpAssigned,
  type PacketInput,
  type WorkerContext,
} from "./packet.ts";
import type { ChatMessage, Item, Routine } from "./store.ts";

it("passes each assignment identifier as one shell argument", () => {
  const packet = followUpAssigned(
    42,
    {
      channelId: "team chat",
      conversationId: "Ops room",
      anchorMessageId: "Ada's message",
      delegationId: "d",
      scope: "chain",
      untilMessageId: null,
      untilAt: null,
      linkedThreadIds: [],
    },
    "",
    "printf '%s\\n'",
  );
  const command = /For a reply, run `([^`]+)`/.exec(packet)![1]!.replace("<text>", "update");
  expect(
    NodeChildProcess.execFileSync("/bin/sh", ["-c", command], { encoding: "utf8" })
      .trimEnd()
      .split("\n"),
  ).toEqual(["team chat", "send", "--reply-to", "Ada's message", "--", "Ops room", "update"]);
});

const NOW = new Date("2026-11-23T09:00:00Z");
const DAY = 86_400_000;

const item = (id: number, daysAgo: number, patch: Partial<Item> = {}): Item => ({
  id,
  title: `Item ${id}`,
  status: "open",
  note: "",
  updatedAt: new Date(NOW.getTime() - daysAgo * DAY).toISOString(),
  setAside: false,
  ...patch,
});

const chat = (index: number, text = `message ${index}`): ChatMessage => ({
  id: `m${index}`,
  botId: "bot",
  role: index % 2 === 0 ? "user" : "bot",
  text,
  createdAt: `t${index}`,
  turnRunId: "run",
});

const input = (patch: Partial<PacketInput>): PacketInput => ({
  name: "Bot",
  instructions: "",
  tool: "t3bot --bot bot",
  workspace: { items: [], threads: [], routines: [] },
  memoryPath: "/memory",
  memoryIndex: "",
  skillsPath: "/skills",
  sharedSkillsPath: "/shared",
  skills: [],
  questions: [],
  recentChat: [],
  newMessages: [],
  attachmentsDir: "/attachments",
  events: [],
  now: NOW,
  firstTurnToday: false,
  connectors: [],
  threadModel: "--provider claudeAgent --model claude-haiku-5-5",
  ...patch,
});

const routine: Routine = {
  id: 1,
  botId: "bot",
  title: "Check CI",
  schedule: { type: "daily", time: "09:00" },
  prompt: "Run the daily checks.",
  nextDueAt: NOW.toISOString(),
};

describe("wake packet", () => {
  it("sends mixed-message facts to memory and appends only standing rules", () => {
    const { howToAct } = buildPacket(input({})).sections;
    expect(howToAct).toContain("Never put facts in");
    expect(howToAct).toContain("instructions, even as context beside a rule.");
    expect(howToAct).toContain(
      "rules with `instructions add` and run `t3bot --bot bot memory flush -` once with the user's entire",
    );
    expect(howToAct).toContain("message verbatim on stdin");
  });
  it("puts stable sections before the inputs on a full wake", () => {
    const linked = {
      threadId: "linked",
      title: "Prior task",
      itemId: 1,
      routineId: null,
      routineMessageId: null,
      botId: "bot",
      projectId: "project",
      follow: "now",
      createdAt: NOW.toISOString(),
      status: "running",
      lastRunKey: null,
      lastRequestId: null,
      takenOver: false,
      handedBackAt: null,
    } as const;
    const packet = buildPacket(
      input({
        workspace: {
          items: [item(1, 8)],
          threads: [linked, { ...linked, itemId: null, threadId: "unlinked", title: "Standalone" }],
          routines: [routine],
        },
        firstTurnToday: true,
        questions: [{ id: 1, text: "Proceed?" }],
        recentChat: [chat(1)],
        events: [routine.prompt],
        newMessages: [chat(2)],
      }),
    );
    expect(packet.text.split("\n")[0]).toBe(
      `You are Bot, a bot working for the user in T3 Code. It is ${NOW.toString()}.`,
    );
    expect(packet.text.match(/^## .+$/gm)).toEqual([
      "## Instructions",
      "## How to act",
      "## Items",
      "## Routines",
      "## Memory",
      "## Reference files",
      "## Waiting for the user's answer",
      "## Stale",
      "## Recent chat",
      "## What happened",
      "## New from the user",
    ]);
    expect(packet.sections.howToAct).toContain("t3bot --bot bot render");
    expect(packet.sections.howToAct).toContain("t3bot --bot bot render --from-thread");
    expect(packet.sections.howToAct).toContain("T3's `:root` theme CSS variables");
    expect(packet.sections.howToAct).toContain("t3bot --bot bot render --help");
    expect(packet.sections.items).toContain(
      '#1 [open] Item 1\n    thread linked "Prior task" (follow now)\nThreads not tied to an item:\n  thread unlinked "Standalone" (follow now)',
    );
    const empty = buildPacket(input({})).text;
    for (const title of ["Recent chat", "What happened", "New from the user"]) {
      expect(empty).toContain(`## ${title}\n\n(none)`);
    }
    expect(empty).not.toContain("## Stale");
    expect(empty).not.toContain("## Waiting for the user's answer");
    expect(packet.sections.routines).toContain('09:00 "Check CI"');
    expect(packet.sections.routines).not.toContain(routine.prompt);
    expect(packet.text.split(routine.prompt)).toHaveLength(2);
  });

  it("repeats only Items when an item changes", () => {
    const workspace = {
      items: [item(1, 0)],
      threads: [],
      routines: [routine],
    };
    const first = buildPacket(input({ workspace }));
    const next = buildPacket(
      input({ workspace: { ...workspace, items: [item(1, 0, { note: "New detail" })] } }),
      first.sections,
    ).text;
    expect(next.split("\n")[0]).toBe(
      `It is ${NOW.toString()}. Only what changed since your last turn follows. End with your reply to the user or NO_REPLY.`,
    );
    expect(next.match(/^## .+$/gm)).toEqual(["## Items"]);
    expect(next).toContain("New detail");
  });

  it("shows a cleared section once", () => {
    const before = buildPacket(
      input({
        workspace: {
          items: [item(1, 0)],
          threads: [],
          routines: [routine],
        },
        questions: [{ id: 1, text: "Proceed?" }],
        memoryIndex: "- [Fact](old.md) — Fact",
        skills: [
          { name: "ship", path: "/skills/ship/SKILL.md", description: "", bytes: 1, shared: false },
        ],
      }),
    );
    const cleared = buildPacket(input({}), before.sections);
    for (const title of ["Items", "Routines", "Reference files"]) {
      expect(cleared.text).toContain(`## ${title}\n\n(none)`);
    }
    expect(cleared.sections.memory).not.toContain("old.md");
    expect(cleared.text).toContain(cleared.sections.memory);
    expect(cleared.text).toContain("## Waiting for the user's answer\n\n(nothing now)");
    expect(buildPacket(input({}), cleared.sections).text).not.toContain("## ");
  });

  it("lists items untouched for a week only on the day's first turn", () => {
    const items = [
      item(1, 8),
      item(2, 2),
      item(3, 9, { status: "done" }),
      item(4, 10, { setAside: true }),
    ];
    const workspace = { items, threads: [], routines: [] };
    const first = buildPacket(input({ workspace, firstTurnToday: true })).text;
    const stale = first.split("Stale")[1]!;
    expect(stale).toContain("#1 Item 1");
    expect(stale).not.toContain("#2");
    expect(stale).not.toContain("#3");
    expect(stale).not.toContain("#4");
    expect(buildPacket(input({ workspace })).text).not.toContain("Stale");
  });

  it("caps recent chat, long messages, and the event list", () => {
    const { text: packet } = buildPacket(
      input({
        recentChat: Array.from({ length: 15 }, (_, index) => chat(index)),
        newMessages: [chat(100, "x".repeat(3_000))],
        events: Array.from({ length: 35 }, (_, index) => `event ${index}`),
      }),
    );
    expect(packet).not.toContain("message 4\n");
    expect(packet).toContain("message 5");
    expect(packet).toContain(`${"x".repeat(2_000)}… (cut)`);
    expect(packet).toContain("- event 29");
    expect(packet).not.toContain("- event 30");
    expect(packet).toContain("- and 5 more");
  });

  it("sends a continuing session only what changed and none of the chat it holds", () => {
    const workspace = { items: [], threads: [], routines: [] };
    const first = buildPacket(
      input({
        instructions: "Watch CI.",
        workspace,
        memoryIndex: "- [Fact](fact.md) — Fact",
        recentChat: [chat(1)],
      }),
    );
    expect(first.text).toContain("Watch CI.");
    expect(first.text).toContain("message 1");

    const next = buildPacket(
      input({
        instructions: "Watch CI.",
        workspace,
        memoryIndex: "- [Fact](fact.md) — Fact\n- [New fact](new.md) — New fact",
        recentChat: [chat(1), chat(2)],
        questions: [{ id: 3, text: "Delete it?" }],
        newMessages: [chat(4, "Go on")],
      }),
      first.sections,
    ).text;
    expect(next).not.toContain("Watch CI.");
    expect(next).not.toContain("message 1");
    expect(next).not.toContain("## Reference files");
    expect(next).toContain("- [New fact](new.md) — New fact");
    expect(next).toContain("question 3: Delete it?");
    expect(next).toContain("Go on");
  });

  it("expands citations as a thread turn does, cutting only the user's words", () => {
    const citation = serializeAssistantCitation({
      version: 1,
      environmentId: EnvironmentId.make("env"),
      threadId: ThreadId.make("bot"),
      messageId: MessageId.make("m1"),
      text: "Pick A.",
      start: 0,
      end: 7,
      prefix: "",
      suffix: " It is faster.",
      comment: "Why not B?",
    });
    const text = buildPacket(
      input({ newMessages: [chat(2, `${citation} ${"x".repeat(3_000)}`)] }),
    ).text;
    const words = `[assistant-quote-1] ${"x".repeat(3_000)}`.slice(0, 2_000);
    expect(text).toContain(`${words}… (cut)\n\n<assistant_citations>`);
    expect(text).toContain('"text": "Pick A."');
    expect(text).toContain('"comment": "Why not B?"');
  });

  it("tells the bot to refer to items by title rather than numeric IDs when talking to the user", () => {
    const { sections } = buildPacket(input({}));
    expect(sections.howToAct).toContain("refer to items by their title");
    expect(sections.howToAct).toContain("never by internal numeric IDs");
    expect(sections.howToAct).toContain("`item edit <id>`");
    expect(sections.howToAct).toContain("`item done <id>`");
  });

  it("previews a message with its citations as quoted words, spaced from the text", () => {
    const cite = (text: string, comment?: string) =>
      serializeAssistantCitation({
        version: 1,
        environmentId: EnvironmentId.make("env"),
        threadId: ThreadId.make("bot"),
        messageId: MessageId.make("m1"),
        text,
        start: 0,
        end: text.length,
        prefix: "",
        suffix: "",
        ...(comment ? { comment } : {}),
      });
    expect(chatPreview(`For ${cite("Pick A.\n", "why?")}and ${cite("B")}then go.`)).toBe(
      'For "Pick A." (why?) and "B" then go.',
    );
  });
});

describe("worker context", () => {
  const empty: WorkerContext = {
    workspacePath: "/bots/b/workspace",
    item: null,
    history: [],
    instructions: "",
    memoryPath: "/bots/b/workspace/memory",
    memoryIndex: "",
    skills: [],
  };
  const userWords = [
    {
      messages: [{ id: "m1", text: "Use  `main`.\nKeep my spacing." }],
    },
  ];

  it("includes the complete instructions, memory index and skill references after the user and item", () => {
    const release = item(1, 0, { title: "Release", note: "Wait for green." });
    const context: WorkerContext = {
      ...empty,
      item: release,
      history: [{ title: "Earlier check", reply: "Looks good." }],
      instructions: "My instructions.\n## For workers\nRun tests.",
      memoryIndex: "## Project\n\n- [CI](ci.md) — CI uses Node 26.",
      skills: [
        {
          name: "deploy",
          description: "How to ship",
          bytes: 500,
          shared: true,
          path: "/bots/skills/deploy/SKILL.md",
        },
        {
          name: "check",
          description: "",
          bytes: 90,
          shared: false,
          path: "/bots/b/workspace/skills/check/SKILL.md",
        },
      ],
    };
    const message = buildWorkerMessage("Ship it.", userWords, context);
    const bot = buildPacket(
      input({
        ...context,
        workspace: { items: [release], threads: [], routines: [] },
      }),
    );
    expect(message).toContain(bot.sections.memory);
    expect(message).toContain(bot.sections.referenceFiles);
    expect(
      message?.replace("(Rules about how the bot hands off work do not apply to you.)\n\n", ""),
    ).toContain(bot.sections.instructions.replace("In the user's words:\n\n", ""));
    expect(bot.sections.items).toContain("#1 [open] Release - Wait for green.");
    expect(message).toBe(
      [
        '<bot_context readonly="true">',
        "",
        "## User's words",
        "",
        "Use  `main`.\nKeep my spacing.",
        "",
        "## Item",
        "",
        "#1 [open] Release - Wait for green.",
        "",
        "Earlier threads:",
        "- Earlier check\nLooks good.",
        "",
        "## Instructions",
        "",
        "(Rules about how the bot hands off work do not apply to you.)",
        "",
        "My instructions.\n## For workers\nRun tests.",
        "",
        "## Memory",
        "",
        "Read individual files from /bots/b/workspace/memory when needed. This directory is read-only to you.",
        "",
        "## Project\n\n- [CI](ci.md) — CI uses Node 26.",
        "",
        "## Reference files",
        "",
        "- skill deploy (shared) (How to ship): /bots/skills/deploy/SKILL.md",
        "- skill check (90 bytes): /bots/b/workspace/skills/check/SKILL.md",
        "",
        "End your final reply with a section headed exactly `## Report` (keep that heading as",
        "is), written in the user's language. Give the status (done, partly done, blocked, or",
        "needs the user), what changed with links to PRs, commits, or files, what you verified",
        "and where the evidence is, what remains unverified, decisions you made beyond the",
        "brief, and any questions the user needs to answer.",
        "Include a Worth remembering item for durable facts future workers need, such as paths,",
        "how to test, ownership, or pitfalls. Omit the item if there are none.",
        "",
        "These files are read-only to you: do not create, edit, or delete anything under /bots/b/workspace.",
        "",
        "</bot_context>",
        "",
        "Ship it.",
      ].join("\n"),
    );
  });

  it("compresses the oldest fresh history first", () => {
    const newer = "latest instruction ".repeat(1_000);
    const message = buildWorkerMessage(
      "Continue.",
      [
        {
          source: "in the thread",
          messages: [{ id: "old", text: "a".repeat(PROVIDER_SEND_TURN_MAX_INPUT_CHARS) }],
        },
        { source: "bot chat", messages: [{ id: "new", text: newer }] },
      ],
      empty,
    );
    expect(message).toContain("… (full message in the thread)");
    expect(message).toContain(newer);
    expect(message!.length).toBeLessThanOrEqual(PROVIDER_SEND_TURN_MAX_INPUT_CHARS);
  });

  it("omits empty sections and skips the block for a plain send with no user messages", () => {
    expect(buildWorkerMessage("Go.", [], empty)).toBe(
      [
        '<bot_context readonly="true">',
        "",
        "## Memory",
        "",
        "Read individual files from /bots/b/workspace/memory when needed. This directory is read-only to you.",
        "",
        "(none)",
        "",
        "End your final reply with a section headed exactly `## Report` (keep that heading as",
        "is), written in the user's language. Give the status (done, partly done, blocked, or",
        "needs the user), what changed with links to PRs, commits, or files, what you verified",
        "and where the evidence is, what remains unverified, decisions you made beyond the",
        "brief, and any questions the user needs to answer.",
        "Include a Worth remembering item for durable facts future workers need, such as paths,",
        "how to test, ownership, or pitfalls. Omit the item if there are none.",
        "",
        "These files are read-only to you: do not create, edit, or delete anything under /bots/b/workspace.",
        "",
        "</bot_context>",
        "",
        "Go.",
      ].join("\n"),
    );
    expect(buildWorkerMessage("Go.", [])).toBe("Go.");
    expect(buildWorkerMessage("Go.", userWords)).toContain("Use  `main`.");
    expect(buildWorkerMessage("Go.", userWords)).not.toContain("/bots/b/workspace");
  });

  it("clips user text before item history and keeps the full instructions, memory index and path", () => {
    const context = {
      ...empty,
      item: item(1, 0, { title: "Release" }),
      history: [{ title: "Prior", reply: "H".repeat(1_500) }],
      instructions: "Whole instructions",
      memoryIndex: "Whole memory",
    };
    const words = [
      {
        messages: [{ id: "m1", text: "U".repeat(5_000) }],
      },
    ];
    const limit = PROVIDER_SEND_TURN_MAX_INPUT_CHARS;
    const first = buildWorkerMessage("p".repeat(limit - 5_000), words, context)!;
    expect(first.length).toBeLessThanOrEqual(limit);
    expect(first).toContain("… (full message in bot chat)");
    expect(first).toContain("H".repeat(1_500));
    const tighter = buildWorkerMessage("p".repeat(limit - 1_500), words, context)!;
    expect(tighter.length).toBeLessThanOrEqual(limit);
    expect(tighter).not.toContain("H".repeat(1_500));
    for (const text of ["Whole instructions", "Whole memory", "/bots/b/workspace/memory"]) {
      expect(tighter).toContain(text);
    }
    expect(buildWorkerMessage("p".repeat(limit), words, context)).toBeNull();
  });
});

describe("memory section", () => {
  it("contains the absolute directory and the full index, and changes with the index", () => {
    const entry = "- [A](a.md) — Before";
    const before = buildPacket(input({ memoryIndex: entry }));
    const after = buildPacket(
      input({ memoryIndex: entry.replace("Before", "After!") }),
      before.sections,
    );
    expect(after.text).toContain("Read individual files from /memory when needed.");
    expect(after.text).toContain("- [A](a.md) — After!");
    expect(after.text).not.toContain("## Reference files");
    expect(after.sections.howToAct).toContain(
      "`instructions edit -` to change or remove instructions only when the user asks",
    );
    expect(after.sections.howToAct).toContain("Do not write to the memory directory.");
  });
});
