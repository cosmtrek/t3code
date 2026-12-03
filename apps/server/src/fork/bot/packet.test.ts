// @effect-diagnostics globalDate:off - Packets render plain Dates; the inputs are fixed instants.
import { describe, expect, it } from "@effect/vitest";

import {
  EnvironmentId,
  MessageId,
  PROVIDER_SEND_TURN_MAX_INPUT_CHARS,
  ThreadId,
} from "@t3tools/contracts";
import { serializeAssistantCitation } from "@t3tools/shared/assistantCitations";

import {
  buildPacket,
  buildWorkerMessage,
  chatPreview,
  type PacketInput,
  type WorkerContext,
} from "./packet.ts";
import type { ChatMessage, Item } from "./store.ts";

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
  role: "",
  tool: "t3bot --bot bot",
  notebook: { items: [], threads: [], routines: [], memory: [] },
  notesPath: "/notes",
  notes: [],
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

describe("wake packet", () => {
  it("lists items untouched for a week only on the day's first turn", () => {
    const items = [
      item(1, 8),
      item(2, 2),
      item(3, 9, { status: "done" }),
      item(4, 10, { setAside: true }),
    ];
    const notebook = { items, threads: [], routines: [], memory: [] };
    const first = buildPacket(input({ notebook, firstTurnToday: true })).text;
    const stale = first.split("Stale")[1]!;
    expect(stale).toContain("#1 Item 1");
    expect(stale).not.toContain("#2");
    expect(stale).not.toContain("#3");
    expect(stale).not.toContain("#4");
    expect(buildPacket(input({ notebook })).text).not.toContain("Stale");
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
    const memory = [{ id: 1, botId: "bot", text: "Fact" }];
    const notebook = { items: [], threads: [], routines: [], memory };
    const first = buildPacket(input({ role: "Watch CI.", notebook, recentChat: [chat(1)] }));
    expect(first.text).toContain("Watch CI.");
    expect(first.text).toContain("message 1");

    const next = buildPacket(
      input({
        role: "Watch CI.",
        notebook: { ...notebook, memory: [...memory, { id: 2, botId: "bot", text: "New fact" }] },
        recentChat: [chat(1), chat(2)],
        questions: [{ id: 3, text: "Delete it?" }],
        newMessages: [chat(4, "Go on")],
      }),
      first.sections,
    ).text;
    expect(next).not.toContain("Watch CI.");
    expect(next).not.toContain("message 1");
    expect(next).not.toContain("Skills:");
    expect(next).toContain("2: New fact");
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
    expect(sections.brief).toContain("refer to items by their title");
    expect(sections.brief).toContain("never by internal numeric IDs");
    expect(sections.brief).toContain("`item edit <id>`");
    expect(sections.brief).toContain("`item done <id>`");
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
    role: "",
    memory: [],
    notesPath: "/bots/b/workspace/notes",
    notes: [],
    skills: [],
  };
  const userWords = [
    {
      precedingReply: "Which branch?",
      messages: [{ id: "m1", text: "Use  `main`.\nKeep my spacing." }],
    },
  ];

  it("includes the complete role, memory and path index after the user and item", () => {
    const message = buildWorkerMessage("Ship it.", userWords, {
      ...empty,
      item: { title: "Release", note: "Wait for green." },
      history: [{ title: "Earlier check", reply: "Looks good." }],
      role: "My role.\n## For workers\nRun tests.",
      memory: [{ id: 1, text: "CI uses Node 26." }],
      notes: [{ name: "plan.md", bytes: 120 }],
      skills: [
        {
          name: "deploy",
          description: "How to ship",
          bytes: 500,
          path: "/bots/skills/deploy/SKILL.md",
        },
        {
          name: "check",
          description: "",
          bytes: 90,
          path: "/bots/b/workspace/skills/check/SKILL.md",
        },
      ],
    });
    expect(message).toBe(
      [
        '<bot_context readonly="true">',
        "",
        "User's words:",
        "",
        "Bot's preceding reply:",
        "Which branch?",
        "",
        "Use  `main`.\nKeep my spacing.",
        "",
        "Item:",
        "Release",
        "Wait for green.",
        "Earlier threads:",
        "- Earlier check\nLooks good.",
        "",
        "Rules (instructions about how the bot hands off work do not apply to you):",
        "My role.\n## For workers\nRun tests.",
        "",
        "Known:",
        "- CI uses Node 26.",
        "",
        "Reference files:",
        "- note plan.md (120 bytes): /bots/b/workspace/notes/plan.md",
        "- skill deploy (How to ship): /bots/skills/deploy/SKILL.md",
        "- skill check (90 bytes): /bots/b/workspace/skills/check/SKILL.md",
        "",
        "These files are read-only to you: do not create, edit, or delete anything under /bots/b/workspace.",
        "</bot_context>",
        "",
        "Ship it.",
      ].join("\n"),
    );
  });

  it("omits empty sections and skips the block for a plain send with no user messages", () => {
    expect(buildWorkerMessage("Go.", [], empty)).toBe(
      [
        '<bot_context readonly="true">',
        "",
        "These files are read-only to you: do not create, edit, or delete anything under /bots/b/workspace.",
        "</bot_context>",
        "",
        "Go.",
      ].join("\n"),
    );
    expect(buildWorkerMessage("Go.", [])).toBe("Go.");
    expect(buildWorkerMessage("Go.", userWords)).toContain("Which branch?");
    expect(buildWorkerMessage("Go.", userWords)).not.toContain("/bots/b/workspace");
  });

  it("clips user text before item history and keeps the full role, memory and index", () => {
    const context = {
      ...empty,
      item: { title: "Release", note: "" },
      history: [{ title: "Prior", reply: "H".repeat(1_500) }],
      role: "Whole role",
      memory: [{ id: 1, text: "Whole memory" }],
      notes: [{ name: "reference", bytes: 120 }],
    };
    const words = [
      {
        precedingReply: "B".repeat(2_050),
        messages: [{ id: "m1", text: "U".repeat(5_000) }],
      },
    ];
    const limit = PROVIDER_SEND_TURN_MAX_INPUT_CHARS;
    const first = buildWorkerMessage("p".repeat(limit - 5_000), words, context)!;
    expect(first.length).toBeLessThanOrEqual(limit);
    expect(first).toContain("… (full message in bot chat)");
    expect(first).toContain("B".repeat(2_000) + "… (cut)");
    expect(first).toContain("H".repeat(1_500));
    const tighter = buildWorkerMessage("p".repeat(limit - 3_000), words, context)!;
    expect(tighter.length).toBeLessThanOrEqual(limit);
    expect(tighter).not.toContain("H".repeat(1_500));
    for (const text of ["Whole role", "Whole memory", "/bots/b/workspace/notes/reference"]) {
      expect(tighter).toContain(text);
    }
    expect(buildWorkerMessage("p".repeat(limit), words, context)).toBeNull();
  });
});

describe("notes section", () => {
  it("changes when a note is edited without changing its size", () => {
    const note = { name: "a.md", bytes: 10, updatedAt: "2026-11-23T08:00:00.000Z" };
    const before = buildPacket(input({ notes: [note] }));
    const after = buildPacket(
      input({ notes: [{ ...note, updatedAt: "2026-11-23T08:30:00.000Z" }] }),
      before.sections,
    );
    expect(after.text).toContain("a.md (10 bytes, edited 2026-11-23T08:30:00.000Z)");
  });
});
