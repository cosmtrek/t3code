import { EnvironmentId } from "@t3tools/contracts";
import { describe, expect, it, vi } from "vite-plus/test";
import { cdp, page as browserPage, userEvent } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import type {
  ConversationResponse,
  InboxConversation,
  InboxDelegation,
  InboxMessage,
} from "../types";
import { ConversationPane, type ConversationPaneHandlers } from "./ConversationPane";
import { HandToBot } from "./HandToBot";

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
    if (path === "/inbox/send") {
      sent.push(init?.body);
      return { failedAttachments: [], unresolvedMentions: [] };
    }
    return page;
  }) as never,
}));
vi.mock(import("./DelegationPane"), async (original) => ({
  ...(await original()),
  useBlockedThreadIds: () => new Set<string>(),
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
  handToBot?: ConversationPaneHandlers["handToBot"],
  onDelegate: ConversationPaneHandlers["onDelegate"] = () => {},
  onSelectDelegation: ConversationPaneHandlers["onSelectDelegation"] = () => {},
) => (
  <ConversationPane
    environmentId={EnvironmentId.make("env")}
    conversation={shown}
    delegations={delegations}
    selectedDelegationId={null}
    onCloseDelegation={() => {}}
    focus={null}
    newSince={null}
    readOnly={false}
    capabilities={["mentions", "quotes"]}
    handlers={{
      onBack: () => {},
      onDiscardDrafts: () => {},
      onSelectDelegation,
      onDelegate,
      ...(handToBot ? { handToBot } : {}),
      onEngage: () => {},
    }}
    refreshOn={() => false}
  />
);

describe("ConversationPane reply box", () => {
  it("stays empty after a sent quote reply when the user comes back to the conversation", async () => {
    localStorage.clear();
    await using screen = await render(pane(conversation));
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

describe("ConversationPane bot handoff", () => {
  const primary = { id: "primary", name: "Ops", paused: false };
  const secondary = { id: "secondary", name: "Support", paused: true };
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
    hasDraft: false,
    lastSentAt: null,
    settledAt: null,
  } satisfies InboxDelegation;

  it("opens the handoff menu on hover with a default bot", async () => {
    const onHandOff = vi.fn();
    const onAddNote = vi.fn();
    const onDelegate = vi.fn();
    await using screen = await render(
      pane(
        conversation,
        [],
        (_message, delegate) => (
          <HandToBot
            handlers={{ default: primary, bots: [primary, secondary] }}
            pending={false}
            onHandOff={onHandOff}
            onAddNote={onAddNote}
            onDelegate={delegate}
          />
        ),
        onDelegate,
      ),
    );
    await expect
      .element(screen.getByRole("button", { name: "Delegate", exact: true }))
      .not.toBeInTheDocument();
    await expect
      .element(screen.getByRole("button", { name: "Hand to Ops" }))
      .not.toBeInTheDocument();
    await screen.getByText(message.text).hover();
    const control = screen.getByRole("button", { name: "Delegate or hand to bot" });
    await expect.element(control).toBeVisible();
    await control.click();
    expect(onHandOff).not.toHaveBeenCalled();
    await expect
      .element(browserPage.getByRole("menuitem", { name: "Ops", exact: true }))
      .toBeVisible();
    await browserPage.getByRole("menuitem", { name: "Support (paused)" }).click();
    expect(onHandOff).toHaveBeenCalledWith(secondary);
    await control.click();
    await browserPage.getByRole("menuitem", { name: "Add instructions…" }).click();
    expect(onAddNote).toHaveBeenCalledWith(primary);
    await control.click();
    await browserPage.getByRole("menuitem", { name: "Delegate to thread…" }).click();
    expect(onDelegate).toHaveBeenCalledWith(message, []);
  });

  it("offers one bot control holding the picker and Delegate when there is no default", async () => {
    const onHandOff = vi.fn();
    const onAddNote = vi.fn();
    const onDelegate = vi.fn();
    await using screen = await render(
      pane(
        conversation,
        [],
        (_message, delegate) => (
          <HandToBot
            handlers={{ default: null, bots: [primary, secondary] }}
            pending={false}
            onHandOff={onHandOff}
            onAddNote={onAddNote}
            onDelegate={delegate}
          />
        ),
        onDelegate,
      ),
    );
    await expect
      .element(screen.getByRole("button", { name: "Delegate", exact: true }))
      .not.toBeInTheDocument();
    const control = screen.getByRole("button", { name: "Delegate or hand to bot" });
    await control.click();
    await browserPage.getByRole("menuitem", { name: "Ops" }).click();
    expect(onHandOff).toHaveBeenCalledWith(primary);
    await control.click();
    await browserPage.getByRole("menuitem", { name: "Add instructions…" }).click();
    expect(onAddNote).toHaveBeenCalledWith(null);
    await control.click();
    await browserPage.getByRole("menuitem", { name: "Delegate to thread…" }).click();
    expect(onDelegate).toHaveBeenCalledWith(message, []);
  });

  it("keeps the plain Delegate button when the channel has no bots", async () => {
    const onDelegate = vi.fn();
    await using screen = await render(pane(conversation, [], () => null, onDelegate));
    await screen.getByRole("button", { name: "Delegate", exact: true }).click();
    expect(onDelegate).toHaveBeenCalledWith(message, []);
  });

  it.each([
    ["Bot", handoff, "Ops: Working"],
    ["Agent", { ...handoff, handler: null }, "Delegation: Delegated"],
  ] as const)(
    "opens an existing %s follow-up from the hover control",
    async (_kind, followUp, marker) => {
      const onSelect = vi.fn();
      await using screen = await render(
        pane(conversation, [followUp], undefined, undefined, onSelect),
      );
      await expect.element(screen.getByRole("button", { name: marker })).toBeVisible();
      await screen.getByText(message.text).hover();
      await screen.getByRole("button", { name: "Open follow-up" }).click();
      expect(onSelect).toHaveBeenCalledWith(followUp);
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
      hasDraft: true,
      createdAt: "2026-11-30T10:01:00.000Z",
    } satisfies InboxDelegation;
    pages.current = { ...page, messages: [reacted] };
    const onSelect = vi.fn();
    try {
      await using screen = await render(
        pane(conversation, [handoff, agent], undefined, undefined, onSelect),
      );
      const bot = screen.getByRole("button", { name: "Ops: Working" });
      const draft = screen.getByRole("button", { name: "Delegation: Draft" });
      const reactions = screen.getByRole("list", { name: "Reactions" });
      await expect.element(bot).toBeVisible();
      await expect.element(reactions).toHaveTextContent("👍Bo, Cy");
      const row = bot.element().parentElement!;
      expect([...row.children].indexOf(draft.element())).toBeGreaterThan(0);
      expect(row.lastElementChild).toBe(reactions.element());
      // Reactions sit in their own row below the message text.
      expect(row.contains(screen.getByText("Which one?").element())).toBe(false);
      await draft.click();
      expect(onSelect).toHaveBeenCalledWith(agent);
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
