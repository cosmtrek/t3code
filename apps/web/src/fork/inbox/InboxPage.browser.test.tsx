import { EnvironmentId } from "@t3tools/contracts";
import { useSyncExternalStore } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import "~/index.css";
import { act, render } from "../../../test/render";
import { forkRequest } from "../forkApiAccess";
import type {
  ConversationResponse,
  DelegationDetail,
  InboxConversation,
  InboxDelegation,
  InboxResponse,
} from "../types";
import { useForkResource } from "../useForkResource";
import { InboxPage } from "./InboxPage";
import { useInboxOverviews } from "./useInboxOverviews";

vi.mock(import("@tanstack/react-router"), async (original) => ({
  ...(await original()),
  useSearch: (() => ({})) as never,
}));
vi.mock(import("../../state/entities"), async (original) => ({
  ...(await original()),
  useQuietThreadShell: () => null,
  useQuietThreadShells: () => [],
}));
vi.mock(import("../forkApiAccess"), async (original) => ({
  ...(await original()),
  forkRequest: vi.fn(),
}));
vi.mock(import("../useForkResource"), async (original) => ({
  ...(await original()),
  useForkResource: vi.fn(),
}));
vi.mock(import("./useInboxOverviews"), () => ({ useInboxOverviews: vi.fn() }));

const when = "2026-11-30T10:00:00.000Z";
const message = {
  id: "m1",
  createdAt: when,
  author: { id: "u1", name: "Ada", isSelf: false },
  mentionsSelf: false,
  text: "Which one should ship?",
  attachments: [],
  links: [],
};
const conversation = {
  id: "team",
  channelId: "ch1",
  kind: "group",
  name: "Team",
  lastActivityAt: when,
  lastMessage: { id: message.id, createdAt: when, author: message.author, preview: message.text },
  unread: false,
  mentioned: false,
  readThroughAt: null,
  muted: false,
} satisfies InboxConversation;
const other = { ...conversation, id: "other", name: "Other", lastMessage: null };
const bot = { kind: "bot", id: "ops", name: "Ops" } as const;
const followUp = {
  id: "d1",
  channelId: conversation.channelId,
  conversationId: conversation.id,
  conversationName: conversation.name,
  anchorMessageId: message.id,
  scope: "chain",
  preview: message.text,
  createdAt: when,
  thread: null,
  handler: bot,
  handlerStatus: "open",
  agentUnseen: false,
  hasDraft: false,
  lastSentAt: null,
  settledAt: null,
} satisfies InboxDelegation;

function setup(testId: string, initial: ReadonlyArray<InboxDelegation>) {
  const environmentId = EnvironmentId.make(testId);
  const access = { read: true, send: true, stale: false };
  vi.mocked(useInboxOverviews).mockReturnValue([
    {
      environmentId,
      label: "Local",
      unreadCount: 0,
      channels: [
        {
          id: conversation.channelId,
          kind: "example",
          name: "Example",
          status: "online",
          statusSince: when,
          lastSyncAt: when,
          selfName: null,
          access,
          capabilities: [],
          unreadCount: 0,
          attention: null,
          error: null,
        },
      ],
    },
  ]);
  let delegations = initial;
  const subscribers = new Set<() => void>();
  const subscribe = (listener: () => void) => {
    subscribers.add(listener);
    return () => {
      subscribers.delete(listener);
    };
  };
  const read = () => delegations;
  const useTestResource: typeof useForkResource = (_environmentId, path) => {
    const currentDelegations = useSyncExternalStore(subscribe, read);
    let data: unknown = null;
    if (path?.startsWith("/inbox/conversations?")) {
      data = {
        access,
        conversations: [conversation, other],
        delegations: currentDelegations,
        stale: false,
        truncatedAtPages: null,
        skipped: 0,
        status: "online",
      } satisfies InboxResponse;
    } else if (path?.startsWith("/inbox/conversation?")) {
      data = {
        messages: [message],
        nextCursor: null,
        stale: false,
        skipped: 0,
      } satisfies ConversationResponse;
    } else if (path?.startsWith("/inbox/delegation?")) {
      const id = new URLSearchParams(path.split("?")[1]).get("delegationId");
      const delegation = currentDelegations.find((item) => item.id === id);
      if (delegation) {
        data = {
          delegation,
          conversation,
          messages: [message],
          complete: true,
          rootMissing: false,
          stale: false,
          skipped: 0,
          canSend: true,
          draft: delegation.hasDraft ? "The second build." : null,
          previousThreads: [],
        } satisfies DelegationDetail;
      }
    } else if (path?.startsWith("/bots/handlers?")) {
      data = { default: bot, bots: [{ ...bot, paused: false }] };
    }
    return { data, loading: false, error: null, refresh: async () => {} } as never;
  };
  vi.mocked(useForkResource).mockImplementation(useTestResource);
  vi.mocked(forkRequest).mockReset().mockResolvedValue({});
  return (next: ReadonlyArray<InboxDelegation>) => {
    delegations = next;
    for (const notify of subscribers) notify();
  };
}

function inboxContainer(width: number) {
  const container = document.createElement("div");
  container.style.width = `${width}px`;
  return container;
}

describe("Inbox follow-up drawer", () => {
  it("opens the drawer as a full-height column, opens from the marker, and highlights the source", async () => {
    await page.viewport(1280, 800);
    const setDelegations = setup("inbox-header", []);
    await using screen = await render(<InboxPage />, { container: inboxContainer(1150) });
    const list = screen.getByRole("region", { name: "Conversations" });
    await list.getByRole("button", { name: /\bTeam\b/ }).click();
    const header = screen.getByRole("button", { name: "Follow-ups" });
    const drawer = screen.getByRole("region", { name: "Delegation", exact: true });
    await expect.element(header).not.toBeInTheDocument();
    await act(() => setDelegations([{ ...followUp, settledAt: when }]));
    await expect.element(header).not.toBeInTheDocument();

    await act(() => setDelegations([followUp]));
    await expect.element(header).toHaveAttribute("aria-expanded", "false");
    const dot = () => screen.container.querySelector("[data-follow-up-attention]");
    expect(dot()).not.toBeInTheDocument();
    await header.click();
    await expect.element(drawer).toBeVisible();
    await expect.element(header).toHaveAttribute("aria-expanded", "true");
    // The drawer is a full-height column: its header shares the top row with the chat's.
    const topOf = (region: string) =>
      screen
        .getByRole("region", { name: region, exact: true })
        .element()
        .querySelector("header")!
        .getBoundingClientRect().top;
    await vi.waitFor(() => expect(topOf("Delegation")).toBe(topOf("Conversation")));
    await header.click();
    await expect.element(drawer).not.toBeInTheDocument();

    await act(() => setDelegations([{ ...followUp, hasDraft: true }]));
    expect(dot()).toBeVisible();
    await expect.element(drawer).not.toBeInTheDocument();
    await screen.getByRole("button", { name: "Ops: Draft" }).click();
    await drawer.getByRole("button", { name: "Show source message" }).click();
    await vi.waitFor(() =>
      expect(screen.container.querySelector('[data-message-id="m1"]')).toHaveClass("bg-primary/6"),
    );
  });

  it("auto-opens on wide conversation selection and closes only after Settle succeeds", async () => {
    await page.viewport(1280, 800);
    const ready = { ...followUp, hasDraft: true };
    const setDelegations = setup("inbox-settle", [ready]);
    await using screen = await render(<InboxPage />, { container: inboxContainer(1150) });
    const list = screen.getByRole("region", { name: "Conversations" });
    await list.getByRole("button", { name: /\bTeam\b/ }).click();
    const drawer = screen.getByRole("region", { name: "Delegation", exact: true });
    const settle = drawer.getByRole("button", { name: "Settle", exact: true });
    await expect.element(settle).toBeVisible();
    const result = Promise.withResolvers<object>();
    vi.mocked(forkRequest).mockReturnValueOnce(result.promise);
    await settle.click();
    await expect.element(settle).toBeVisible();
    expect(forkRequest).toHaveBeenCalledWith(EnvironmentId.make("inbox-settle"), "/inbox/settle", {
      method: "POST",
      body: { channelId: conversation.channelId, delegationId: ready.id, settled: true },
    });
    result.reject(new Error("Failed to settle"));
    await expect.element(settle).toBeVisible();
    vi.mocked(forkRequest).mockImplementationOnce(async () => {
      setDelegations([{ ...ready, hasDraft: false, settledAt: when }]);
      return {} as never;
    });
    await settle.click();
    await expect.element(drawer).not.toBeInTheDocument();
    await expect
      .element(screen.getByRole("button", { name: "Follow-ups" }))
      .not.toBeInTheDocument();

    await list.getByRole("button", { name: /\bOther\b/ }).click();
    await list.getByRole("button", { name: /\bTeam\b/ }).click();
    await expect.element(drawer).not.toBeInTheDocument();
  });

  it("leaves the conversation visible on narrow selection and handoff", async () => {
    await page.viewport(700, 800);
    const setDelegations = setup("inbox-narrow", [{ ...followUp, hasDraft: true }]);
    await using screen = await render(<InboxPage />, { container: inboxContainer(650) });
    const list = screen.getByRole("region", { name: "Conversations" });
    await list.getByRole("button", { name: /\bTeam\b/ }).click();
    const drawer = screen.getByRole("region", { name: "Delegation", exact: true });
    await expect.element(drawer).not.toBeInTheDocument();

    await act(() => setDelegations([]));
    await screen
      .getByRole("region", { name: "Conversation", exact: true })
      .getByText(message.text)
      .hover();
    await screen.getByRole("button", { name: "Delegate", exact: true }).click();
    vi.mocked(forkRequest).mockImplementationOnce(async () => {
      setDelegations([followUp]);
      return { delegationId: followUp.id } as never;
    });
    await page.getByRole("button", { name: `Hand to ${bot.name}` }).click();
    await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();

    await expect.element(screen.getByRole("button", { name: "Ops: Working" })).toBeVisible();
    await expect.element(drawer).not.toBeInTheDocument();
  });
});
