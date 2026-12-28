import {
  draftReplyMode,
  mentionablePeople,
  mentionsIn,
  replyModes,
} from "@t3tools/fork-client/inbox-draft";
import { toHtml } from "hast-util-to-html";
import { describe, expect, it } from "vite-plus/test";

import { wordsHast } from "../../markdown/wordsHast";

import type { InboxConversation, InboxDelegation, InboxMessage } from "../types";
import {
  anchorOf,
  conversationRows,
  emptyListTitle,
  followUpMarkerState,
  gistOf,
  lastMessageLine,
  looksLikeMarkdown,
  mentionParts,
  mentionSuggestions,
  mergeConversationPages,
  mergeThreadReplies,
  cardText,
  forwardEntries,
  NEEDS_YOU_STATUSES,
  nestChatListMarkdown,
  needsYou,
  minuteToMs,
  matchesFilter,
  matchesSearch,
  mostPressingFollowUpState,
  partitionFollowUps,
  quoteOf,
  quoteOfMessage,
  shortLink,
  topicsOf,
  withoutMention,
} from "./inboxView";

describe("emptyListTitle", () => {
  it.each([
    ["all", "No conversations"],
    ["dm", "No DMs"],
    ["topics", "No topic groups"],
  ] as const)("names an empty list filtered to %s", (filter, title) => {
    expect(emptyListTitle(filter)).toBe(title);
  });

  it("accounts for search queries and open follow-up filtering", () => {
    expect(emptyListTitle("all", { hasSearch: true })).toBe("No matching conversations");
    expect(emptyListTitle("all", { onlyOpenFollowUp: true })).toBe(
      "No conversations with open follow-ups",
    );
    expect(emptyListTitle("dm", { onlyOpenFollowUp: true })).toBe("No DMs with open follow-ups");
  });
});

describe("matchesSearch", () => {
  const conversation: Pick<InboxConversation, "kind" | "name" | "lastMessage"> = {
    kind: "group",
    name: "Platform team",
    lastMessage: {
      id: "m1",
      createdAt: "2026-11-30T10:00:00.000Z",
      author: { id: "u1", name: "Priya", isSelf: false },
      preview: "Cache hit rate dropped",
    },
  };

  it("matches by title, message preview, or unsent draft text", () => {
    expect(matchesSearch(conversation, "")).toBe(true);
    expect(matchesSearch(conversation, "platform")).toBe(true);
    expect(matchesSearch(conversation, "cache hit")).toBe(true);
    expect(matchesSearch(conversation, "priya")).toBe(true);
    expect(matchesSearch(conversation, "rollback plan", "Preparing rollback plan")).toBe(true);
    expect(matchesSearch(conversation, "unrelated", "Preparing rollback plan")).toBe(false);
  });
});

describe("mergeThreadReplies", () => {
  const baseMessage = (id: string, minute: number, text: string): InboxMessage => ({
    id,
    createdAt: `2026-11-30T10:0${minute}:00.000Z`,
    author: { id: "u1", name: "Ada", isSelf: false },
    mentionsSelf: false,
    text,
    attachments: [],
    links: [],
  });

  it("merges on-demand replies with timeline replies, drops the root, and deduplicates in order", () => {
    const root = baseMessage("r0", 0, "Root");
    const early = { ...baseMessage("r1", 1, "First reply"), rootId: "r0", inThread: true };
    const lateOld = { ...baseMessage("r2", 2, "Stale reply"), rootId: "r0", inThread: true };
    const lateFresh = { ...baseMessage("r2", 2, "Fresh reply"), rootId: "r0", inThread: true };
    const loadedRows = conversationRows([root, lateFresh], [])[0]!.thread;
    const merged = mergeThreadReplies("r0", loadedRows, [root, early, lateOld], [], [root]);
    expect(merged.map((row) => [row.message.id, row.message.text])).toEqual([
      ["r1", "First reply"],
      ["r2", "Fresh reply"],
    ]);
  });

  it("keeps fetched timeline quotes out of the thread but uses them for quote previews", () => {
    const root = baseMessage("r0", 0, "Root");
    const timelineQuote: InboxMessage = {
      ...baseMessage("q1", 1, "Timeline quote with a chart"),
      rootId: root.id,
      inThread: false,
      replyTo: { id: root.id, authorName: "Ada", preview: root.text },
      attachments: [{ key: "chart", kind: "image", name: "chart.png" }],
    };
    const unmarkedQuote: InboxMessage = {
      ...baseMessage("q2", 2, "Another timeline quote"),
      rootId: root.id,
      replyTo: { id: root.id, authorName: "Ada", preview: root.text },
    };
    const reply: InboxMessage = {
      ...baseMessage("r1", 3, "Thread reply"),
      rootId: root.id,
      inThread: true,
      replyTo: { id: timelineQuote.id, authorName: null, preview: null },
    };

    const merged = mergeThreadReplies(
      root.id,
      [],
      [root, timelineQuote, unmarkedQuote, reply],
      [],
      [root],
    );

    expect(merged.map((row) => row.message.id)).toEqual([reply.id]);
    expect(merged[0]).toMatchObject({
      quote: "Ada: Timeline quote with a chart",
      quoteImage: { messageId: timelineQuote.id, key: "chart", name: "chart.png" },
    });
  });
});

describe("followUpMarkerState", () => {
  const thread = {
    threadId: "t1",
    projectId: "p1",
    title: null,
    status: "idle",
    runCompletedAt: null,
    createdAt: "2026-11-30T10:00:00.000Z",
    detachedAt: null,
  } as const;
  const base = {
    agentUnseen: false,
    thread,
    handler: null,
    lastSentAt: null,
    settledAt: null,
  };
  const quiet = null;

  it.each(["approval", "input", "request", "limited", "failed"] as const)(
    "shows %s rather than inferring Done from a finished run",
    (status) =>
      expect(
        followUpMarkerState(
          { ...base, thread: { ...thread, runCompletedAt: "2026-11-30T11:00:00.000Z" } },
          status,
        ),
      ).toBe(status),
  );

  it("treats action threads as waiting on the user", () => {
    expect(followUpMarkerState(base, "action")).toBe("input");
    expect(NEEDS_YOU_STATUSES.has("action")).toBe(true);
  });

  it("says Working while running, Replied/Ready while open, and Done only when settled", () => {
    expect(followUpMarkerState(base, "working")).toBe("working");
    expect(followUpMarkerState({ ...base, lastSentAt: "2026-11-30T11:00:00.000Z" }, quiet)).toBe(
      "replied",
    );
    expect(followUpMarkerState({ ...base, settledAt: "2026-11-30T11:00:00.000Z" }, quiet)).toBe(
      "done",
    );
    expect(followUpMarkerState({ ...base, settledAt: "2026-11-30T11:00:00.000Z" }, "failed")).toBe(
      "done",
    );
    expect(followUpMarkerState(base, quiet)).toBe("delegated");
    expect(
      followUpMarkerState(
        { ...base, thread: { ...thread, runCompletedAt: "2026-11-30T11:00:00.000Z" } },
        quiet,
      ),
    ).toBe("ready");
    expect(
      followUpMarkerState(
        {
          ...base,
          lastSentAt: "2026-11-30T11:05:00.000Z",
          thread: { ...thread, runCompletedAt: "2026-11-30T11:00:00.000Z" },
        },
        quiet,
      ),
    ).toBe("replied");
  });

  it("ignores a detached thread's status", () => {
    const detached = { ...base, thread: { ...thread, detachedAt: "2026-11-30T11:00:00.000Z" } };
    expect(followUpMarkerState(detached, "input")).toBe("delegated");
  });

  it("folds workspace status with approval and settlement precedence", () => {
    const bot = { ...base, thread: null, handler: { kind: "bot", id: "b", name: "Ops" } } as const;
    expect(followUpMarkerState(bot, quiet)).toBe("working");
    expect(followUpMarkerState({ ...bot, handlerStatus: "open" }, quiet)).toBe("working");
    expect(followUpMarkerState({ ...bot, handlerStatus: "waiting" }, quiet)).toBe("delegated");
    expect(followUpMarkerState({ ...bot, handlerStatus: "done" }, quiet)).toBe("ready");
    expect(followUpMarkerState({ ...bot, awaitingApproval: true }, quiet)).toBe("approval");
    expect(
      followUpMarkerState(
        { ...bot, handlerStatus: "open", lastSentAt: "2026-11-30T11:00:00.000Z" },
        quiet,
      ),
    ).toBe("replied");
    expect(
      followUpMarkerState(
        { ...bot, handlerStatus: "waiting", settledAt: "2026-11-30T11:00:00.000Z" },
        quiet,
      ),
    ).toBe("done");
  });
});

describe("mostPressingFollowUpState", () => {
  it("ranks approval and input above failed, working, ready/replied, and delegated", () => {
    expect(mostPressingFollowUpState([])).toBeNull();
    expect(mostPressingFollowUpState(["delegated", "ready", "working"])).toBe("working");
    expect(mostPressingFollowUpState(["working", "input", "failed"])).toBe("input");
    expect(mostPressingFollowUpState(["input", "approval"])).toBe("approval");
  });
});

describe("needsYou", () => {
  const conversation = (extra: Partial<InboxConversation>) =>
    ({
      kind: "group",
      unread: false,
      mentioned: false,
      muted: false,
      ...extra,
    }) as InboxConversation;
  it("includes unread DMs, mentions, and open follow-ups waiting on approval or input", () => {
    expect(needsYou(conversation({ kind: "dm", unread: true }))).toBe(true);
    expect(needsYou(conversation({ mentioned: true }))).toBe(true);
    expect(needsYou(conversation({}), "approval")).toBe(true);
    expect(needsYou(conversation({}), "input")).toBe(true);
    expect(needsYou(conversation({}), "working")).toBe(false);
    expect(needsYou(conversation({}), "ready")).toBe(false);
    expect(needsYou(conversation({}), "replied")).toBe(false);
    expect(needsYou(conversation({}), "done")).toBe(false);
    expect(needsYou(conversation({}))).toBe(false);
    expect(needsYou(conversation({ unread: true }))).toBe(false);
  });

  it("includes a muted DM only when it mentions the user", () => {
    const mutedDm = conversation({ kind: "dm", unread: true, muted: true });
    expect(needsYou(mutedDm)).toBe(false);
    expect(needsYou({ ...mutedDm, mentioned: true })).toBe(true);
  });
});

describe("partitionFollowUps", () => {
  const delegation = (id: string, extra: Partial<InboxDelegation> = {}) =>
    ({
      id,
      agentUnseen: false,
      settledAt: null,
      thread: null,
      ...extra,
    }) as InboxDelegation;

  it("splits open and settled follow-ups while keeping each group in server order", () => {
    const result = partitionFollowUps([
      delegation("done-1", { settledAt: "2026-11-26T00:00:00Z" }),
      delegation("open-1"),
      delegation("done-2", { settledAt: "2026-11-25T00:00:00Z" }),
      delegation("open-2"),
    ]);
    expect(result.open.map((item) => item.id)).toEqual(["open-1", "open-2"]);
    expect(result.done.map((item) => item.id)).toEqual(["done-1", "done-2"]);
  });
});

describe("lastMessageLine", () => {
  const line = (kind: "dm" | "group", name: string, isSelf: boolean) =>
    lastMessageLine({
      kind,
      lastMessage: { id: "m", createdAt: "", author: { id: "u", name, isSelf }, preview: "hi" },
    });
  it.each([
    ["names the author in a group", line("group", "Sam", false), "Sam: hi"],
    ["leaves the other person out of a DM", line("dm", "Sam", false), "hi"],
    ["says when I wrote last", line("dm", "Me", true), "You: hi"],
    ["leaves out a nameless author", line("group", " ", false), "hi"],
  ])("%s", (_case, actual, expected) => {
    expect(actual).toBe(expected);
  });
});

describe("minuteToMs", () => {
  it("reads useNowMinute's zoneless minute as UTC", () => {
    expect(minuteToMs("2026-11-15T14:41")).toBe(Date.UTC(2026, 10, 15, 14, 41));
  });
});

describe("conversationRows", () => {
  const message = (id: string, replyTo: InboxMessage["replyTo"] = null, author = "Sam") =>
    ({
      id,
      replyTo,
      text: `text ${id}`,
      attachments: [],
      author: { id: author, name: author, isSelf: false },
    }) as Partial<InboxMessage> as InboxMessage;

  it("quotes what a reply answers: the loaded message, else the adapter's preview", () => {
    const rows = conversationRows(
      [
        message("r1"),
        message("a1", { id: "r1", authorName: null, preview: null }, "Kim"),
        message("o2", { id: "o1", authorName: "Lee", preview: "older text" }),
        message("o3", { id: "gone", authorName: null, preview: null }),
      ],
      [{ id: "d1", anchorMessageId: "r1" } as InboxDelegation],
    );
    expect(rows.map((row) => [row.message.id, row.quote, row.delegations.length])).toEqual([
      ["r1", null, 1],
      ["a1", "Sam: text r1", 0],
      ["o2", "Lee: older text", 0],
      ["o3", "An earlier message", 0],
    ]);
  });

  it("carries the image of a quoted message that is loaded, to preview from the quote", () => {
    const image = {
      ...message("img"),
      text: "",
      attachments: [
        { key: "f1", kind: "file", name: "a.pdf" },
        { key: "i1", kind: "image", name: "chart.png" },
      ],
    } as InboxMessage;
    const rows = conversationRows(
      [
        image,
        message("a1", { id: "img", authorName: null, preview: null }, "Kim"),
        message("a2", { id: "r9", authorName: "Lee", preview: "[Image]" }),
      ],
      [],
    );
    expect(rows.map((row) => row.quoteImage)).toEqual([
      null,
      { messageId: "img", key: "i1", name: "chart.png" },
      null,
    ]);
  });

  it("keeps a thread's replies under its root, off the timeline", () => {
    const inThread = (id: string, rootId: string) =>
      ({ ...message(id), rootId, inThread: true }) as InboxMessage;
    const rows = conversationRows(
      [
        message("r1"),
        inThread("t1", "r1"),
        // A quoted reply has a root too, and stays on the timeline.
        { ...message("q1"), rootId: "r1" } as InboxMessage,
        inThread("t2", "r1"),
        inThread("orphan", "not-loaded"),
      ],
      [],
    );
    expect(
      rows.map((row) => [row.message.id, row.thread.map((reply) => reply.message.id)]),
    ).toEqual([
      ["r1", ["t1", "t2"]],
      ["q1", []],
      ["orphan", []],
    ]);
  });

  it("orders topics by their newest reply, and gathers replies whose post is not loaded", () => {
    const at = (id: string, minute: number, extra: Partial<InboxMessage> = {}) =>
      ({
        ...message(id),
        createdAt: `2026-11-16T10:${String(minute).padStart(2, "0")}:00Z`,
        ...extra,
      }) as InboxMessage;
    const reply = (id: string, minute: number, rootId: string) =>
      at(id, minute, {
        rootId,
        inThread: true,
        replyTo: { id: rootId, authorName: "Lee", preview: "old post" },
      });
    const topics = topicsOf(
      conversationRows(
        [
          at("old", 1),
          at("new", 2),
          reply("r1", 3, "old"),
          reply("o1", 4, "gone"),
          reply("o2", 5, "gone"),
        ],
        [],
      ),
    );
    expect(
      topics.map((topic) => [
        topic.id,
        topic.post?.message.id ?? null,
        topic.heading,
        topic.replies.map((row) => row.message.id),
      ]),
    ).toEqual([
      ["new", "new", null, []],
      ["old", "old", null, ["r1"]],
      ["gone", null, { author: "Lee", text: "old post" }, ["o1", "o2"]],
    ]);
  });

  it("writes a folded reply as one line, naming an image or file when it has no text", () => {
    expect(gistOf({ ...message("a"), text: "first\n  second" })).toBe("first second");
    const image = {
      ...message("b"),
      text: "",
      richSummary: null,
      attachments: [{ key: "k", kind: "image" as const, name: "x.png" }],
    };
    expect(gistOf(image)).toBe("[Image]");
    expect(quoteOfMessage(image)).toBe("Sam: [Image]");
    const forward = {
      ...message("c"),
      text: "Jordan 12:20: the export failed",
      richSummary: "Forwarded · 2 messages",
    };
    expect(gistOf(forward)).toBe("Forwarded · 2 messages");
    expect(quoteOfMessage(forward)).toBe("Sam: Forwarded · 2 messages");
  });

  it("previews Markdown as the words it shows", () => {
    const text = [
      "##### Release notes",
      "- Ran `vp test` on **main**",
      "> See [the PR](https://example.com/pr/1)",
      "```ts",
      "const x = 1;",
      "```",
      "| a | b |",
      "| --- | --- |",
    ].join("\n");
    expect(gistOf({ ...message("md"), text })).toBe(
      "Release notes: Ran vp test on main See the PR const x = 1; a b",
    );
    expect(gistOf({ ...message("plain"), text: "a | b, 2 * 3 = 6" })).toBe("a | b, 2 * 3 = 6");
  });

  it("cuts a quote at 40 characters", () => {
    expect(quoteOf("Sam", "a".repeat(41))).toBe(`Sam: ${"a".repeat(40)}…`);
  });
});

describe("anchorOf", () => {
  it("delegates a reply thread from its root and a range from the message itself", () => {
    const reply = { id: "m2", rootId: "m1" } as InboxMessage;
    expect(anchorOf(reply, "chain")).toBe("m1");
    expect(anchorOf(reply, "range")).toBe("m2");
    expect(anchorOf({ id: "m1", rootId: null } as InboxMessage, "chain")).toBe("m1");
  });
});

describe("mergeConversationPages", () => {
  const message = (id: string, minute: number) =>
    ({ id, createdAt: `2026-12-01T10:0${minute}:00.000Z` }) as InboxMessage;
  const [m1, m2, m3, m4, m5, m6] = [1, 2, 3, 4, 5, 6].map((minute) =>
    message(`m${minute}`, minute),
  );
  const newest = { messages: [m3!, m4!], nextCursor: "c3" };

  it("puts the earlier list above the newest page, once each", () => {
    const older = { messages: [m1!, m2!, m3!, m4!], nextCursor: "c1" };
    expect(mergeConversationPages(newest, older)).toMatchObject({
      messages: [m1, m2, m3, m4],
      nextCursor: "c1",
    });
  });

  it("keeps earlier messages when a new one pushes the newest page forward", () => {
    const older = { messages: [m1!, m2!, m3!, m4!], nextCursor: "c1" };
    const moved = { messages: [m4!, m5!], nextCursor: "c4" };
    expect(mergeConversationPages(moved, older)).toMatchObject({
      messages: [m1, m2, m3, m4, m5],
      nextCursor: "c1",
    });
  });

  it("drops a message deleted from inside the newest page", () => {
    const older = { messages: [m1!, m2!, m3!, m4!, m5!], nextCursor: "c1" };
    const page = { messages: [m3!, m5!], nextCursor: "c3" };
    expect(mergeConversationPages(page, older).messages).toEqual([m1, m2, m3, m5]);
  });

  it("drops the earlier list once the newest page no longer overlaps it", () => {
    const older = { messages: [m1!, m2!, m3!, m4!], nextCursor: "c1" };
    const far = { messages: [m5!, m6!], nextCursor: "c5" };
    expect(mergeConversationPages(far, older)).toEqual({ ...far, older: null });
  });
});

describe("forwardEntries", () => {
  const fallback = "请升级至最新版本客户端，以查看内容";

  it("splits a forward into speakers, with indented lines continuing a message", () => {
    const text = [
      "黄钟涛: @Mew 过一下代码",
      "  https://example.com/review/1",
      "Mew: 任务已完成",
      "黄钟涛：第一行",
      "  ",
      "  这些不是问题",
    ].join("\n");
    expect(forwardEntries("合并转发 · Review 共3条", text)).toEqual([
      {
        author: "黄钟涛",
        time: null,
        text: "@Mew 过一下代码\nhttps://example.com/review/1",
        card: null,
      },
      { author: "Mew", time: null, text: "任务已完成", card: null },
      { author: "黄钟涛", time: null, text: "第一行\n\n这些不是问题", card: null },
    ]);
  });

  it("keeps each message's send time out of the speaker's name", () => {
    const text = ["李远方 16:30: [图片]", "董鑫功 12-04 17:03: 你先试下：a.ts:1"].join("\n");
    expect(forwardEntries("合并转发 · XAgent 共2条", text)).toEqual([
      { author: "李远方", time: "16:30", text: "[图片]", card: null },
      { author: "董鑫功", time: "12-04 17:03", text: "你先试下：a.ts:1", card: null },
    ]);
  });

  it("shows a forwarded card's body without the upgrade notice or the repeated preview", () => {
    const text = [
      "Mew: [卡片]",
      `  ${fallback}代码审查 需修改。 MR !2887 审的是 v7。 位置 问题 a.ts:147 不会结束等待。代码审查需修改。MR !2887`,
      "Mew: [卡片]",
      `  ${fallback}收到，这几项我不再跟进。`,
    ].join("\n");
    expect(forwardEntries("合并转发 · Review 共2条", text)).toEqual([
      {
        author: "Mew",
        time: null,
        text: "",
        card: "代码审查 需修改。 MR !2887 审的是 v7。 位置 问题 a.ts:147 不会结束等待。",
      },
      { author: "Mew", time: null, text: "", card: "收到，这几项我不再跟进。" },
    ]);
  });

  it("leaves other rich messages and unshaped text alone", () => {
    expect(forwardEntries("[Card] Release 2.14.0", "Status: ready")).toBeNull();
    expect(forwardEntries("Forwarded · 2 messages", "  no speaker here")).toBeNull();
  });
});

describe("cardText", () => {
  it("keeps short repeats that are the card's own words", () => {
    expect(cardText("OK OK")).toBe("OK OK");
  });
});

describe("mentions", () => {
  const from = (id: string, name: string, isSelf = false) =>
    ({ author: { id, name, isSelf } }) as InboxMessage;
  const people = mentionablePeople([
    from("u1", "Zhang San"),
    from("u2", "Zhang Sanfeng"),
    from("u3", "Li"),
    from("u4", "Li"),
    from("me", "Me", true),
    from("u1", "Zhang San"),
  ]);

  it("offers everyone else who wrote, except a name two people share", () => {
    expect(people.map((person) => person.userId)).toEqual(["u1", "u2"]);
  });

  it("reads each @ as the longest name after it, once per person", () => {
    const found = mentionsIn("@Zhang Sanfeng, cc@Zhang San @Zhang San @Li @Me @nobody", people);
    expect(found.map((person) => person.userId)).toEqual(["u2", "u1"]);
  });

  it("takes back only the @name a quote reply put in front", () => {
    expect(withoutMention("@Zhang San ", "Zhang San")).toBe("");
    expect(withoutMention("@Zhang San hi", "Zhang San")).toBe("hi");
    expect(withoutMention("@Zhang Sanfeng hi", "Zhang San")).toBe("@Zhang Sanfeng hi");
    expect(withoutMention("hi @Zhang San", "Zhang San")).toBe("hi @Zhang San");
  });

  it("suggests names for the @ at the caret until one is complete", () => {
    const names = (text: string) =>
      mentionSuggestions(text, text.length, people)?.people.map((person) => person.name);
    expect(names("ping @zh")).toEqual(["Zhang San", "Zhang Sanfeng"]);
    expect(names("ping @Zhang San")).toEqual(["Zhang Sanfeng"]);
    expect(names("ping @Zhang Sanfeng")).toBeUndefined();
    expect(names("a@b\nzh")).toBeUndefined();
    expect(mentionSuggestions("ping @zh", 8, people)?.start).toBe(5);
  });
});

describe("replyModes", () => {
  const timeline = { id: "m1", inThread: false } as InboxMessage;
  const inThread = { id: "m2", inThread: true, rootId: "m1" } as InboxMessage;

  it("offers a quote, a thread, or both, as the chat app does", () => {
    expect(replyModes("group", timeline, false)).toBeNull();
    expect(replyModes("dm", timeline, true)).toEqual(["quote"]);
    expect(replyModes("topic_group", timeline, true)).toEqual(["thread"]);
    expect(replyModes("group", inThread, true)).toEqual(["thread"]);
    expect(replyModes("group", timeline, true)).toEqual(["quote", "thread"]);
  });

  it("answers a draft in the thread its message already has, and quotes it otherwise", () => {
    const both = ["quote", "thread"] as const;
    expect(draftReplyMode(both, timeline, [timeline])).toBe("quote");
    expect(draftReplyMode(both, timeline, [timeline, inThread])).toBe("thread");
    expect(draftReplyMode(["thread"], timeline, [timeline])).toBe("thread");
  });
});

describe("shortLink", () => {
  it.each([
    ["https://cloud.example.net/argos/alarm/detail/0/351?zone=CN", "cloud.example.net/argos/…"],
    ["https://go.example.com/approval?id=1", "go.example.com/approval/…"],
    ["https://www.example.com/docs", "example.com/docs"],
    ["https://example.com/", "example.com"],
    ["not a url", "not a url"],
  ])("%s", (link, expected) => {
    expect(shortLink(link)).toBe(expected);
  });
});

describe("matchesFilter", () => {
  it.each([
    ["dm", "dm", true],
    ["groups", "group", true],
    ["groups", "topic_group", false],
    ["topics", "topic_group", true],
    ["all", undefined, true],
    ["dm", undefined, false],
  ] as const)("%s takes a %s conversation: %s", (filter, kind, expected) => {
    expect(matchesFilter(filter, kind)).toBe(expected);
  });
});

describe("mentionParts", () => {
  const marked = (text: string, mentions?: ReadonlyArray<{ name: string; isSelf: boolean }>) =>
    mentionParts(text, mentions)
      .map((part) =>
        part.mention === null ? part.text : part.mention.self ? `{${part.text}}` : `[${part.text}]`,
      )
      .join("");
  it.each([
    ["@肖凡 解答下呢", "[@肖凡] 解答下呢"],
    ["应该没理解错吧@周帅 前端大佬", "应该没理解错吧[@周帅] 前端大佬"],
    ["@Sam, @Priya: look", "[@Sam], [@Priya]: look"],
    ["mail sam@example.com", "mail sam@example.com"],
    ["just @", "just @"],
  ])("guesses %s", (text, expected) => {
    expect(marked(text)).toBe(expected);
  });

  it("marks the adapter's names exactly, longest first, and only those", () => {
    const mentions = [
      { name: "Zhang San", isSelf: false },
      { name: "Zhang Sanfeng", isSelf: true },
    ];
    expect(marked("@Zhang Sanfeng and @Zhang San, not @Li", mentions)).toBe(
      "{@Zhang Sanfeng} and [@Zhang San], not @Li",
    );
    expect(marked("@Li here", [])).toBe("@Li here");
  });
});

describe("looksLikeMarkdown", () => {
  it("takes headings, lists, code, bold, and links as Markdown", () => {
    expect(looksLikeMarkdown("### 1. 部署通道契约收敛\n- 通道统一")).toBe(true);
    expect(looksLikeMarkdown("改为 `POST /apps/:app_id/deployment-plan`")).toBe(true);
    expect(looksLikeMarkdown("这是 **破坏性变更**")).toBe(true);
    expect(looksLikeMarkdown("见 [Note](https://example.com/a)")).toBe(true);
    expect(looksLikeMarkdown("1. first\n2. second")).toBe(true);
  });

  it("leaves chat text alone", () => {
    expect(looksLikeMarkdown("ok, ship it #123")).toBe(false);
    expect(looksLikeMarkdown("@Zhang San 看下 https://example.com/x?a=1")).toBe(false);
    expect(looksLikeMarkdown("3*4 = 12, a_b_c")).toBe(false);
  });
});

describe("nestChatListMarkdown", () => {
  const listHtml = (markdown: string) =>
    toHtml(
      wordsHast(nestChatListMarkdown(markdown), {
        math: false,
        breaks: true,
        escapeHtml: false,
        insights: false,
        extensions: {},
      }),
    ).replaceAll(/\s*dir="ltr"|\n/g, "");
  const nested =
    "<ol><li>工具注册</li><li>应用生成<ol><li>工坊上：A</li><li>xagent上：B</li></ol></li><li>运行时</li></ol>";

  it.each([
    [
      "lettered sub-items",
      "1. 工具注册\n2. 应用生成\n   a. 工坊上：A\n   b. xagent上：B\n3. 运行时",
    ],
    [
      "two-space sub-items",
      "1. 工具注册\n2. 应用生成\n  1. 工坊上：A\n  2. xagent上：B\n3. 运行时",
    ],
    [
      "tab-lettered sub-items",
      "1. 工具注册\n2. 应用生成\n\ta. 工坊上：A\n\tb. xagent上：B\n3. 运行时",
    ],
  ])("keeps %s nested under their item", (_, markdown) => {
    expect(listHtml(markdown)).toBe(nested);
  });

  it("nests a third level and keeps continuation lines with their item", () => {
    expect(
      nestChatListMarkdown("1. top\n  a. sub\n    i. deep\n    ii. deeper\n        more\n2. next"),
    ).toBe("1. top\n   1. sub\n      1. deep\n      2. deeper\n         more\n2. next");
  });

  it("leaves valid lists, prose, and code alone", () => {
    for (const text of [
      "1. one\n   1. nested\n2. two",
      "- a\n  - b",
      "a. not a list\n  b. still prose",
      "```\n1. x\n  a. y\n```",
    ]) {
      expect(nestChatListMarkdown(text)).toBe(text);
    }
  });
});
