import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { ForkApiError } from "@t3tools/fork-client/http";
import { describe, expect, it, vi } from "vite-plus/test";
import { cdp, page as browserPage, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../../test/render";
import type {
  ConversationResponse,
  InboxConversation,
  InboxDelegation,
  InboxMessage,
} from "../types";
import { ConversationPane, type ConversationPaneHandlers } from "./ConversationPane";

const PIXEL = vi.hoisted(
  () =>
    "data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' width='4' height='4'><rect width='4' height='4' fill='%23c76'/></svg>",
);
const sent = vi.hoisted(() => [] as Array<unknown>);

const message: InboxMessage = {
  id: "m1",
  createdAt: "2026-11-30T10:00:00.000Z",
  author: { id: "u1", name: "Ada", isSelf: false },
  mentionsSelf: false,
  text: "Which one?",
  attachments: [],
  links: [],
};
const page: ConversationResponse = {
  messages: [message],
  nextCursor: null,
  stale: false,
  skipped: 0,
};

const pages = { current: page };
/** What a request for an earlier page answers. */
const earlierPage = { current: page };
/** Optional override for `/inbox/send` failure testing. */
const sendFailure = { current: null as Error | null };
/** Optional override for `?root=` thread reply loading. */
const threadPages = new Map<string, ConversationResponse>();
const requestedPaths: string[] = [];

vi.mock(import("../useForkResource"), async (original) => ({
  ...(await original()),
  useForkResource: (() => ({
    data: pages.current,
    error: null,
    loading: false,
    refresh: async () => {},
  })) as never,
}));
vi.mock(import("../forkApiAccess"), async (original) => ({
  ...(await original()),
  useForkAccess: () => ({ httpBase: "", wsBase: "", query: {}, credentials: false }),
  // Any media path loads as a tiny image, so thumbnails render without a server.
  forkUrl: () => PIXEL,
  forkRequest: (async (_environmentId: unknown, path: string, init?: { body?: unknown }) => {
    requestedPaths.push(path);
    if (path === "/inbox/send") {
      if (sendFailure.current) throw sendFailure.current;
      sent.push(init?.body);
      return { failedAttachments: [], unresolvedMentions: [] };
    }
    const root = new URL(path, "http://example.invalid").searchParams.get("root");
    if (root && threadPages.has(root)) return threadPages.get(root)!;
    return earlierPage.current;
  }) as never,
}));
vi.mock(import("./followUpStatus"), async (original) => ({
  ...(await original()),
}));

const conversation: InboxConversation = {
  id: "c1",
  channelId: "ch1",
  kind: "group",
  name: "Team",
  lastActivityAt: message.createdAt,
  lastMessage: null,
  unread: false,
  mentioned: false,
  readThroughAt: null,
  muted: false,
};

const pane = (
  shown: InboxConversation,
  delegations: ReadonlyArray<InboxDelegation> = [],
  onDelegate: ConversationPaneHandlers["onDelegate"] = () => {},
  onOpenDelegation: ConversationPaneHandlers["onOpenDelegation"] = () => {},
  onSettleDelegation: ConversationPaneHandlers["onSettleDelegation"] = async () => {},
) => (
  <ConversationPane
    environmentId={EnvironmentId.make("env")}
    conversation={shown}
    delegations={delegations}
    focus={null}
    newSince={null}
    readOnly={false}
    capabilities={["mentions", "quotes"]}
    handlers={{
      onBack: () => {},
      onOpenDelegation,
      onSettleDelegation,
      onDelegate,
      onEngage: () => {},
    }}
    refreshOn={() => false}
  />
);

describe("ConversationPane reply box", () => {
  it("stays empty after a sent quote reply when the user comes back to the conversation", async () => {
    localStorage.clear();
    await using screen = await render(pane(conversation));
    await screen.getByText(message.text).hover();
    await screen.getByRole("button", { name: "Reply", exact: true }).click();
    const box = screen.getByRole("textbox", { name: "Reply" });
    await expect.element(box).toHaveFocus();
    for (const text of ["m", "me", "mei", "meig", "meigu", "meiguan"]) {
      await cdp().send("Input.imeSetComposition", {
        text,
        selectionStart: text.length,
        selectionEnd: text.length,
      });
    }
    await cdp().send("Input.insertText", { text: "没管" });
    await expect.element(box).toHaveValue("@Ada 没管");
    await userEvent.keyboard("{Enter}");
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    await expect.element(box).toHaveValue("");

    await screen.rerender(pane({ ...conversation, id: "c2", name: "Other" }));
    await screen.rerender(pane(conversation));
    await expect.element(screen.getByRole("textbox", { name: "Reply" })).toHaveValue("");
    await expect.element(screen.getByText(/Replying to/)).not.toBeInTheDocument();
  });
});

it("fills the conversation even when the global chat width is narrow", async () => {
  pages.current = page;
  await using screen = await render(
    <div className="w-[640px] [--chat-content-max-width:240px]">{pane(conversation)}</div>,
  );
  const bounds = screen
    .getByRole("region", { name: "Conversation" })
    .element()
    .getBoundingClientRect();
  const list = screen.getByText(message.text).element().closest("ol")!;
  const messages = list.getBoundingClientRect();
  const scroller = list.parentElement!.parentElement!;
  const composer = screen
    .getByRole("textbox", { name: "Reply" })
    .element()
    .closest('[data-slot="composer-shell"]')!
    .getBoundingClientRect();
  expect(messages.left).toBe(bounds.left);
  expect(messages.width).toBe(scroller.clientWidth);
  expect(composer.left - bounds.left).toBeCloseTo(bounds.right - composer.right);
  expect(composer.width).toBeGreaterThan(600);
});

it("resumes the author header after a break between messages from the same sender", async () => {
  pages.current = {
    ...page,
    messages: [
      message,
      { ...message, id: "m2", createdAt: "2026-11-30T10:02:00.000Z", text: "Same run" },
      { ...message, id: "m3", createdAt: "2026-11-30T10:08:00.000Z", text: "After a break" },
    ],
  };
  try {
    await using screen = await render(pane(conversation));
    const rows = screen.getByRole("article");
    await expect.element(rows).toHaveLength(3);
    await expect.element(rows.nth(0).getByText("Ada", { exact: true })).toBeVisible();
    await expect.element(rows.nth(1).getByText("Ada", { exact: true })).not.toBeInTheDocument();
    await expect.element(rows.nth(2).getByText("Ada", { exact: true })).toBeVisible();
  } finally {
    pages.current = page;
  }
});

it("keeps the author header on a follow-on message that mentions me only by flag", async () => {
  pages.current = {
    ...page,
    messages: [
      message,
      {
        ...message,
        id: "m2",
        createdAt: "2026-11-30T10:01:00.000Z",
        text: "@Ricko online",
        mentionsSelf: true,
      },
    ],
  };
  try {
    await using screen = await render(pane(conversation));
    const rows = screen.getByRole("article");
    await expect.element(rows).toHaveLength(2);
    await expect.element(rows.nth(1).getByText("Ada", { exact: true })).toBeVisible();
    await expect.element(rows.nth(1).getByText("@you", { exact: true })).toBeVisible();
  } finally {
    pages.current = page;
  }
});

it("shows a topic whose post is not loaded under its author, as a post would read", async () => {
  const reply = (id: string, minute: number, text: string) => ({
    ...message,
    id,
    createdAt: `2026-11-30T10:0${minute}:00.000Z`,
    text,
    rootId: "gone",
    inThread: true,
    replyTo: { id: "gone", authorName: "Lee", preview: "Please review MR 3155" },
  });
  pages.current = { ...page, messages: [reply("r1", 1, "Looks good"), reply("r2", 2, "Merged")] };
  try {
    await using screen = await render(pane({ ...conversation, kind: "topic_group" }));
    await expect.element(screen.getByText("Lee", { exact: true })).toBeVisible();
    await expect.element(screen.getByText("Please review MR 3155")).toBeVisible();
    await expect.element(screen.getByText("Lee: Please review MR 3155")).not.toBeInTheDocument();
  } finally {
    pages.current = page;
  }
});

it("says a topic's post was not loaded when no reply quotes it, without a second earlier", async () => {
  const reply = (id: string, minute: number) => ({
    ...message,
    id,
    createdAt: `2026-11-30T10:0${minute}:00.000Z`,
    text: `reply ${id}`,
    rootId: "gone",
    inThread: true,
    replyTo: { id: "gone", authorName: null, preview: null },
  });
  pages.current = { ...page, messages: [reply("r1", 1), reply("r2", 2), reply("r3", 3)] };
  try {
    await using screen = await render(pane({ ...conversation, kind: "topic_group" }));
    await expect.element(screen.getByText("Original post not loaded")).toBeVisible();
    await expect.element(screen.getByRole("button", { name: /1 earlier reply/ })).toBeVisible();
    expect(screen.container.textContent?.match(/earlier/gi)).toHaveLength(1);
  } finally {
    pages.current = page;
  }
});

describe("ConversationPane follow-ups", () => {
  const primary = { id: "primary", name: "Ops", paused: false };
  const handoff = {
    id: "follow-up",
    channelId: conversation.channelId,
    conversationId: conversation.id,
    conversationName: conversation.name,
    anchorMessageId: message.id,
    scope: "chain",
    preview: message.text,
    createdAt: message.createdAt,
    thread: null,
    handler: { id: primary.id, kind: "bot", name: primary.name },
    agentUnseen: false,

    lastSentAt: null,
    settledAt: null,
  } satisfies InboxDelegation;

  it("opens Delegate straight from the Bot icon, with no menu in between", async () => {
    const onDelegate = vi.fn();
    await using screen = await render(pane(conversation, [], onDelegate));
    await screen.getByText(message.text).hover();
    await screen.getByRole("button", { name: "Delegate", exact: true }).click();
    expect(onDelegate).toHaveBeenCalledWith(message, []);
    await expect.element(browserPage.getByRole("menu")).not.toBeInTheDocument();
  });

  const agentThread = {
    threadId: "t1",
    projectId: "p1",
    title: "Fix CORS 502",
    status: "idle",
    runCompletedAt: null,
    createdAt: message.createdAt,
    detachedAt: null,
  } as const;

  it.each([
    ["Bot", handoff, "Ops: Working", "Open in Ops", "/bots?environmentId=env&botId=primary"],
    [
      "Agent",
      { ...handoff, handler: null, thread: agentThread },
      "Fix CORS 502: Delegated",
      "Open thread",
      "/env/t1",
    ],
  ] as const)(
    "links an existing %s follow-up from both the marker and hover toolbar",
    async (_kind, followUp, marker, toolbarLabel, href) => {
      const onOpen = vi.fn();
      await using screen = await render(pane(conversation, [followUp], undefined, onOpen));
      const markerLink = screen.getByRole("link", { name: marker });
      await expect.element(markerLink).toHaveAttribute("href", href);
      await screen.getByText(message.text).hover();
      const toolbarLink = screen.getByRole("link", { name: toolbarLabel });
      await expect.element(toolbarLink).toHaveAttribute("href", href);
      await toolbarLink.click();
      expect(onOpen).toHaveBeenCalledWith(followUp);
    },
  );

  it("leads the row under the message with the follow-up markers, then the reactions", async () => {
    const reacted = {
      ...message,
      reactions: [
        { key: "THUMBSUP", emoji: "👍", count: 2, users: ["Bo", "Cy"], includesSelf: false },
      ],
    } satisfies InboxMessage;
    const agent = {
      ...handoff,
      id: "agent-follow-up",
      handler: null,
      thread: agentThread,
      createdAt: "2026-11-30T10:01:00.000Z",
    } satisfies InboxDelegation;
    pages.current = { ...page, messages: [reacted] };
    const onOpen = vi.fn();
    try {
      await using screen = await render(pane(conversation, [handoff, agent], undefined, onOpen));
      const bot = screen.getByRole("link", { name: "Ops: Working" });
      const agentMarker = screen.getByRole("link", { name: "Fix CORS 502: Delegated" });
      const reactions = screen.getByRole("list", { name: "Reactions" });
      await expect.element(bot).toBeVisible();
      await expect.element(reactions).toHaveTextContent("👍Bo, Cy");
      const row = bot.element().parentElement!;
      expect([...row.children].indexOf(agentMarker.element())).toBeGreaterThan(0);
      expect(row.lastElementChild).toBe(reactions.element());
      // Reactions sit in their own row below the message text.
      expect(row.contains(screen.getByText("Which one?").element())).toBe(false);
      await agentMarker.click();
      expect(onOpen).toHaveBeenCalledWith(agent);
    } finally {
      pages.current = page;
    }
  });
});

describe("ConversationPane quotes", () => {
  const chart: InboxMessage = {
    ...message,
    id: "img",
    author: { id: "u2", name: "Lee", isSelf: false },
    text: "",
    attachments: [{ key: "k1", kind: "image", name: "chart.png" }],
  };
  const reply = (replyTo: NonNullable<InboxMessage["replyTo"]>): InboxMessage => ({
    ...message,
    id: "reply",
    createdAt: "2026-11-30T10:05:00.000Z",
    text: "See this",
    replyTo,
  });

  it("previews the image a reply quotes, opening it full size on click", async () => {
    pages.current = {
      ...page,
      messages: [chart, reply({ id: "img", authorName: null, preview: null })],
    };
    try {
      await using screen = await render(pane(conversation));
      const quote = screen.getByText("Lee: [Image]");
      await expect.element(quote).toBeVisible();
      const thumbnail = quote.element().parentElement!.querySelector("button")!;
      expect(thumbnail.getAttribute("aria-label")).toBe("Expand chart.png");
      await userEvent.click(thumbnail);
      await expect
        .element(browserPage.getByRole("button", { name: "Close image preview" }))
        .toBeVisible();
    } finally {
      pages.current = page;
    }
  });

  it("keeps a quote of a message it has not loaded as text alone", async () => {
    pages.current = {
      ...page,
      messages: [reply({ id: "old", authorName: "Lee", preview: "[Image]" })],
    };
    try {
      await using screen = await render(pane(conversation));
      const quote = screen.getByText("Lee: [Image]");
      await expect.element(quote).toBeVisible();
      expect(quote.element().parentElement!.querySelector("button")).toBeNull();
    } finally {
      pages.current = page;
    }
  });
});

it("keeps the earlier messages the reader loaded when a new message arrives", async () => {
  const at = (id: string, minute: number, text: string): InboxMessage => ({
    ...message,
    id,
    createdAt: `2026-11-30T10:0${minute}:00.000Z`,
    text,
  });
  pages.current = {
    ...page,
    messages: [at("m3", 3, "Third"), at("m4", 4, "Fourth")],
    nextCursor: "c3",
  };
  earlierPage.current = {
    ...page,
    messages: [at("m1", 1, "First"), at("m2", 2, "Second")],
    nextCursor: null,
  };
  await using screen = await render(pane(conversation));
  await screen.getByRole("button", { name: "Load earlier messages" }).click();
  await expect.element(screen.getByText("First")).toBeInTheDocument();

  // The newest page now starts one later, so "Third" is no longer in it.
  pages.current = { ...pages.current, messages: [at("m4", 4, "Fourth"), at("m5", 5, "Fifth")] };
  await screen.rerender(pane(conversation));
  await expect.element(screen.getByText("Fifth")).toBeInTheDocument();
  for (const text of ["First", "Second", "Third"]) {
    await expect.element(screen.getByText(text, { exact: true })).toBeInTheDocument();
  }
  pages.current = page;
  earlierPage.current = page;
});

it("lists a forward by speaker and shows a forwarded card without the upgrade notice", async () => {
  pages.current = {
    ...page,
    messages: [
      {
        ...message,
        richSummary: "合并转发 · Review 共2条",
        text: "黄钟涛: @Mew 过一下代码\nMew: [卡片]\n  请升级至最新版本客户端，以查看内容代码审查 需修改。 MR !2887 还要再看。代码审查需修改。MR !2887",
      },
    ],
  };
  await using screen = await render(pane(conversation));
  await expect.element(screen.getByText(/@Mew 过一下代码/)).toBeInTheDocument();
  await expect.element(screen.getByText("Card", { exact: true })).toBeInTheDocument();
  await expect
    .element(screen.getByText("代码审查 需修改。 MR !2887 还要再看。", { exact: true }))
    .toBeInTheDocument();
  await expect.element(screen.getByText(/请升级至最新版本客户端/)).not.toBeInTheDocument();
  pages.current = page;
});

describe("ConversationPane ergonomics, errors, touch actions, and on-demand replies", () => {
  it("renders non-truncating Delivery unknown alert with Retry and Dismiss", async () => {
    localStorage.clear();
    sent.length = 0;
    sendFailure.current = new ForkApiError(504, "delivery_unknown", "Timed out");
    try {
      await using screen = await render(pane(conversation));

      const box = screen.getByRole("textbox", { name: "Reply" });
      await userEvent.fill(box, "Checking deployment now");
      await userEvent.keyboard("{Enter}");

      const alert = screen.getByRole("alert");
      await expect.element(alert).toBeVisible();
      await expect
        .element(
          alert.getByText(
            "Delivery unknown: the adapter did not confirm the message. Check the chat before sending again.",
          ),
        )
        .toBeVisible();
      await expect.element(alert.getByRole("button", { name: "Retry" })).toBeVisible();
      await expect.element(alert.getByRole("button", { name: "Dismiss error" })).toBeVisible();

      // Retry succeeds once the failure clears.
      sendFailure.current = null;
      await alert.getByRole("button", { name: "Retry" }).click();
      await vi.waitFor(() => expect(sent).toHaveLength(1));
      await expect.element(screen.getByRole("alert")).not.toBeInTheDocument();
      await expect.element(box).toHaveValue("");
    } finally {
      sendFailure.current = null;
    }
  });

  it("shows the normal-group reply toggle for replyCount > 0 and loads replies on demand", async () => {
    requestedPaths.length = 0;
    threadPages.clear();
    const rootMessage: InboxMessage = {
      ...message,
      id: "root-1",
      text: "Who owns the retry budget?",
      replyCount: 2,
    };
    const reply1: InboxMessage = {
      ...message,
      id: "rep-1",
      rootId: "root-1",
      inThread: true,
      createdAt: "2026-11-30T10:05:00.000Z",
      author: { id: "u2", name: "Sam", isSelf: false },
      text: "I own it this quarter.",
    };
    const reply2: InboxMessage = {
      ...message,
      id: "rep-2",
      rootId: "root-1",
      inThread: true,
      createdAt: "2026-11-30T10:06:00.000Z",
      author: { id: "u3", name: "Priya", isSelf: false },
      text: "Let's raise the cap to 5.",
    };
    pages.current = { ...page, messages: [rootMessage] };
    threadPages.set("root-1", {
      messages: [rootMessage, reply1, reply2],
      nextCursor: null,
      stale: false,
      skipped: 0,
    });
    try {
      await using screen = await render(pane(conversation));
      const toggle = screen.getByRole("button", { name: /2 replies/ });
      await expect.element(toggle).toBeVisible();
      await expect.element(toggle).toHaveAttribute("aria-expanded", "false");

      await toggle.click();
      await expect.element(toggle).toHaveAttribute("aria-expanded", "true");
      await expect.element(screen.getByText("I own it this quarter.")).toBeVisible();
      await expect.element(screen.getByText("Let's raise the cap to 5.")).toBeVisible();
      expect(requestedPaths.some((path) => path.includes("root=root-1"))).toBe(true);
    } finally {
      pages.current = page;
      threadPages.clear();
    }
  });

  it("shows a timeline quote only once after expanding its root's thread", async () => {
    const rootMessage: InboxMessage = {
      ...message,
      id: "root-1",
      text: "Who owns the retry budget?",
      replyCount: 1,
    };
    const timelineQuote: InboxMessage = {
      ...message,
      id: "q-1",
      rootId: rootMessage.id,
      inThread: false,
      replyTo: { id: rootMessage.id, authorName: "Ada", preview: rootMessage.text },
      createdAt: "2026-11-30T10:01:00.000Z",
      text: "The budget came up at standup.",
    };
    const threadReply: InboxMessage = {
      ...message,
      id: "rep-1",
      rootId: rootMessage.id,
      inThread: true,
      createdAt: "2026-11-30T10:02:00.000Z",
      author: { id: "u2", name: "Sam", isSelf: false },
      text: "I own it this quarter.",
    };
    pages.current = { ...page, messages: [rootMessage, timelineQuote] };
    threadPages.set(rootMessage.id, {
      ...page,
      messages: [rootMessage, timelineQuote, threadReply],
    });
    try {
      await using screen = await render(pane(conversation));
      const quoteText = screen.getByText(timelineQuote.text, { exact: true });
      await expect.element(quoteText).toBeVisible();
      await screen.getByRole("button", { name: "1 reply", exact: true }).click();

      const thread = screen.getByRole("list").getByRole("list");
      await expect.element(thread.getByText(threadReply.text, { exact: true })).toBeVisible();
      await expect.element(quoteText).toHaveLength(1);
      await expect.element(quoteText).toBeVisible();
    } finally {
      pages.current = page;
      threadPages.delete(rootMessage.id);
    }
  });

  it("toggles inline touch actions on tap when pointer is coarse", async () => {
    const originalMatchMedia = window.matchMedia.bind(window);
    const matchMediaSpy = vi.spyOn(window, "matchMedia").mockImplementation((query) => {
      if (query === "(pointer: coarse)") {
        return {
          ...originalMatchMedia(query),
          matches: true,
          media: query,
          addEventListener: () => {},
          removeEventListener: () => {},
        } as MediaQueryList;
      }
      return originalMatchMedia(query);
    });
    const messageWithLink: InboxMessage = {
      ...message,
      openUrl: "https://chat.example.com/c1/m1",
    };
    pages.current = { ...page, messages: [messageWithLink] };
    const onDelegate = vi.fn();
    try {
      await using screen = await render(pane(conversation, [], onDelegate));
      await expect
        .element(screen.getByRole("toolbar", { name: "Message actions" }))
        .not.toBeInTheDocument();

      await screen.getByText(messageWithLink.text).click();
      const toolbar = screen.getByRole("toolbar", { name: "Message actions" });
      await expect.element(toolbar).toBeInTheDocument();
      await expect
        .element(toolbar.getByRole("button", { name: "Reply", exact: true }))
        .toBeInTheDocument();
      await expect
        .element(toolbar.getByRole("button", { name: "Delegate", exact: true }))
        .toBeInTheDocument();
      await expect.element(toolbar.getByRole("link", { name: "Open in app" })).toBeInTheDocument();

      // Clicking again collapses the strip.
      await screen.getByText(messageWithLink.text).click();
      await expect
        .element(screen.getByRole("toolbar", { name: "Message actions" }))
        .not.toBeInTheDocument();
    } finally {
      matchMediaSpy.mockRestore();
      pages.current = page;
    }
  });
});
