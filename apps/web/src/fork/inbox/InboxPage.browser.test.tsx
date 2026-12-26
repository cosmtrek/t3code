import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useSyncExternalStore } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { act, render } from "../../../test/render";
import { forkRequest } from "../forkApiAccess";
import type {
  ConversationResponse,
  InboxConversation,
  InboxDelegation,
  InboxResponse,
} from "../types";
import { useForkResource } from "../useForkResource";
import { InboxPage } from "./InboxPage";
import { replyDraftKey, saveReply } from "./replyDrafts";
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
  lastSentAt: null,
  settledAt: null,
} satisfies InboxDelegation;

const agentFollowUp = {
  ...followUp,
  id: "d2",
  handler: null,
  handlerStatus: null,
  thread: {
    threadId: "t1",
    projectId: "p1",
    title: "Release check",
    status: "idle",
    runCompletedAt: null,
    createdAt: when,
    detachedAt: null,
  },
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
  const requestedPaths: string[] = [];
  const useTestResource: typeof useForkResource = (_environmentId, path) => {
    if (path) requestedPaths.push(path);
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
    } else if (path?.startsWith("/bots/handlers?")) {
      data = { default: bot, bots: [{ ...bot, paused: false }] };
    } else if (path?.startsWith("/bots/profile?")) {
      data = {
        items: [
          {
            id: 1,
            title: "Which one?",
            status: "open",
            note: "Checked both builds.\nThe second one is the fix.",
            initialInstructions: "Check both builds.",
            updatedAt: "2026-11-30T10:05:00.000Z",
            setAside: false,
            followUp: { delegationId: followUp.id },
          },
        ],
        threads: [],
        routines: [],
      };
    }
    return { data, loading: false, error: null, refresh: async () => {} } as never;
  };
  vi.mocked(useForkResource).mockImplementation(useTestResource);
  vi.mocked(forkRequest).mockReset().mockResolvedValue({});
  return {
    setDelegations: (next: ReadonlyArray<InboxDelegation>) => {
      delegations = next;
      for (const notify of subscribers) notify();
    },
    requestedPaths,
  };
}

function inboxContainer(width: number) {
  const container = document.createElement("div");
  container.style.width = `${width}px`;
  return container;
}

describe("Inbox follow-ups", () => {
  it("links markers straight to the Bot or thread without opening a drawer", async () => {
    await page.viewport(1280, 800);
    const { setDelegations } = setup("inbox-links", []);
    await using screen = await render(<InboxPage />, { container: inboxContainer(1150) });
    const list = screen.getByRole("region", { name: "Conversations" });
    await list.getByRole("button", { name: /\bTeam\b/ }).click();
    const header = screen.getByRole("button", { name: "Follow-ups" });
    await expect.element(header).not.toBeInTheDocument();

    await act(() => setDelegations([followUp, agentFollowUp]));
    await expect.element(header).toHaveAttribute("aria-expanded", "false");
    await expect.element(header).toHaveTextContent("2");
    expect(screen.container.querySelector("[data-follow-up-attention]")).not.toBeInTheDocument();

    const botMarker = screen.getByRole("link", { name: "Ops: Working" });
    await expect
      .element(botMarker)
      .toHaveAttribute("href", "/bots?environmentId=inbox-links&botId=ops");
    const agentMarker = screen.getByRole("link", { name: "Release check: Delegated" });
    await expect.element(agentMarker).toHaveAttribute("href", "/inbox-links/t1");

    await act(() =>
      setDelegations([
        {
          ...agentFollowUp,
          thread: { ...agentFollowUp.thread, status: "deleted" },
        },
      ]),
    );
    await expect
      .element(screen.getByRole("button", { name: "Release check: Deleted" }))
      .toBeDisabled();
  });

  it("lists open and done follow-ups in the header popover and settles/reopens them", async () => {
    await page.viewport(1280, 800);
    const { setDelegations } = setup("inbox-popover", [followUp]);
    await using screen = await render(<InboxPage />, { container: inboxContainer(1150) });
    const list = screen.getByRole("region", { name: "Conversations" });
    await list.getByRole("button", { name: /\bTeam\b/ }).click();

    await screen.getByRole("button", { name: "Follow-ups" }).click();
    const popover = page.getByRole("dialog", { name: "Follow-ups" });
    await expect.element(popover).toBeVisible();
    await expect
      .element(popover.getByRole("link", { name: /Ops/ }))
      .toHaveAttribute("href", "/bots?environmentId=inbox-popover&botId=ops");

    const settle = popover.getByRole("button", { name: "Settle", exact: true });
    vi.mocked(forkRequest).mockImplementationOnce(async () => {
      setDelegations([{ ...followUp, settledAt: when }]);
      return {} as never;
    });
    await settle.click();
    expect(forkRequest).toHaveBeenCalledWith(EnvironmentId.make("inbox-popover"), "/inbox/settle", {
      method: "POST",
      body: { channelId: conversation.channelId, delegationId: followUp.id, settled: true },
    });

    // Settled follow-ups keep the header control available so they can be reopened.
    const reopen = popover.getByRole("button", { name: "Reopen", exact: true });
    await expect.element(reopen).toBeVisible();
    vi.mocked(forkRequest).mockImplementationOnce(async () => {
      setDelegations([followUp]);
      return {} as never;
    });
    await reopen.click();
    expect(forkRequest).toHaveBeenLastCalledWith(
      EnvironmentId.make("inbox-popover"),
      "/inbox/settle",
      {
        method: "POST",
        body: { channelId: conversation.channelId, delegationId: followUp.id, settled: false },
      },
    );
  });

  it("keeps the conversation visible on narrow layouts when handing off", async () => {
    await page.viewport(700, 800);
    const { setDelegations } = setup("inbox-narrow", []);
    await using screen = await render(<InboxPage />, { container: inboxContainer(650) });
    const list = screen.getByRole("region", { name: "Conversations" });
    await list.getByRole("button", { name: /\bTeam\b/ }).click();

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

    await expect.element(screen.getByRole("link", { name: "Ops: Working" })).toBeVisible();
  });

  it("loads bot preview lazily on hover without action buttons and shows Deleted on settled deleted threads", async () => {
    await page.viewport(1280, 800);
    const deletedSettled: InboxDelegation = {
      ...agentFollowUp,
      id: "d-deleted-settled",
      settledAt: when,
      thread: { ...agentFollowUp.thread, status: "deleted", detachedAt: when },
    };
    const { requestedPaths } = setup("inbox-preview", [
      { ...followUp, handlerStatus: "done", settledAt: when },
      deletedSettled,
    ]);
    await using screen = await render(<InboxPage />, { container: inboxContainer(1150) });
    const list = screen.getByRole("region", { name: "Conversations" });
    await list.getByRole("button", { name: /\bTeam\b/ }).click();

    expect(requestedPaths.some((path) => path.startsWith("/bots/profile?"))).toBe(false);
    await screen.getByRole("link", { name: "Ops: Done" }).hover();
    await expect.element(page.getByText(/The second one is the fix\./)).toBeVisible();
    expect(requestedPaths.some((path) => path.startsWith("/bots/profile?"))).toBe(true);
    const previewPopup = page
      .getByText(/The second one is the fix\./)
      .element()
      .closest('[data-slot="preview-card-popup"]')!;
    expect(previewPopup.querySelectorAll("button")).toHaveLength(0);

    await screen.getByRole("button", { name: "Follow-ups" }).click();
    const popover = page.getByRole("dialog", { name: "Follow-ups" });
    await expect.element(popover.getByText("Deleted", { exact: true })).toBeVisible();
  });

  it("shows Ready instead of Done for open finished follow-ups and displays a row dot", async () => {
    await page.viewport(1280, 800);
    const readyFollowUp: InboxDelegation = {
      ...agentFollowUp,
      id: "d-ready",
      thread: { ...agentFollowUp.thread, runCompletedAt: when },
    };
    setup("inbox-ready", [readyFollowUp]);
    await using screen = await render(<InboxPage />, { container: inboxContainer(1150) });
    const list = screen.getByRole("region", { name: "Conversations" });
    await expect.element(list.getByRole("img", { name: "Follow-up: Ready" })).toBeVisible();
    await list.getByRole("button", { name: /\bTeam\b/ }).click();

    await expect.element(screen.getByRole("link", { name: "Release check: Ready" })).toBeVisible();
    const trigger = screen.getByRole("button", { name: "Follow-ups" });
    await expect.element(trigger).toHaveTextContent("1");
    await trigger.click();
    const popover = page.getByRole("dialog", { name: "Follow-ups" });
    await expect.element(popover.getByText("Ready", { exact: true })).toBeVisible();
    await expect.element(popover.getByText("Done", { exact: true })).not.toBeInTheDocument();
  });

  it("shows a single-line conversation header and filters by search/draft/open follow-up", async () => {
    localStorage.clear();
    await page.viewport(1280, 800);
    const testId = "inbox-search-filter";
    setup(testId, [followUp]);
    saveReply(replyDraftKey(testId, conversation.channelId, other.id), {
      text: "Drafting release notes",
      replyTo: null,
    });
    await using screen = await render(<InboxPage />, { container: inboxContainer(1150) });

    // Single channel renders clean header without redundant channel/environment dropdowns.
    await expect.element(screen.getByRole("heading", { name: "Example" })).toBeVisible();
    await expect.element(screen.getByRole("button", { name: "Channel" })).not.toBeInTheDocument();

    const list = screen.getByRole("region", { name: "Conversations" });
    await expect.element(list.getByText("[Draft]", { exact: false })).toBeVisible();

    // Local search matches saved draft text as well as titles/previews.
    const search = screen.getByRole("searchbox", { name: "Search conversations" });
    await userEvent.fill(search, "release notes");
    await expect.element(list.getByRole("button", { name: /\bOther\b/ })).toBeVisible();
    await expect.element(list.getByRole("button", { name: /\bTeam\b/ })).not.toBeInTheDocument();

    await screen.getByRole("button", { name: "Clear search" }).click();
    await expect.element(list.getByRole("button", { name: /\bTeam\b/ })).toBeVisible();

    // Filters menu supports Has open follow-up and marks the trigger active.
    await screen.getByRole("button", { name: "Filters" }).click();
    await page.getByRole("menuitemcheckbox", { name: "Has open follow-up" }).click();
    await userEvent.keyboard("{Escape}");
    await expect.element(list.getByRole("button", { name: /\bTeam\b/ })).toBeVisible();
    await expect.element(list.getByRole("button", { name: /\bOther\b/ })).not.toBeInTheDocument();
    expect(screen.container.querySelector("[data-filter-active='true']")).toBeInTheDocument();

    await list.getByRole("button", { name: /\bTeam\b/ }).click();
    const detail = screen.getByRole("region", { name: "Conversation", exact: true });
    await expect.element(detail.getByRole("heading", { name: "Team", exact: true })).toBeVisible();
    await expect.element(detail.getByText("Example · Group")).not.toBeInTheDocument();
    localStorage.clear();
  });

  it("merges multi-environment channels into one switcher with attention cue", async () => {
    localStorage.clear();
    await page.viewport(1280, 800);
    const access = { read: true, send: true, stale: false };
    const envA = EnvironmentId.make("inbox-multi-a");
    const envB = EnvironmentId.make("inbox-multi-b");
    setup("inbox-multi-a", []);
    vi.mocked(useInboxOverviews).mockReturnValue([
      {
        environmentId: envA,
        label: "Work Mac",
        unreadCount: 0,
        channels: [
          {
            id: "ch1",
            kind: "example",
            name: "Feishu",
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
      {
        environmentId: envB,
        label: "Home Linux",
        unreadCount: 2,
        channels: [
          {
            id: "ch2",
            kind: "example",
            name: "Slack",
            status: "online",
            statusSince: when,
            lastSyncAt: when,
            selfName: null,
            access,
            capabilities: [],
            unreadCount: 2,
            attention: null,
            error: null,
          },
        ],
      },
    ]);

    await using screen = await render(<InboxPage />, { container: inboxContainer(1150) });
    const switcher = screen.getByRole("button", { name: "Channel" });
    await expect.element(switcher).toBeVisible();
    expect(switcher.element().querySelector('[aria-label="Other channels need you"]')).toBeTruthy();

    await switcher.click();
    await expect.element(page.getByText("Work Mac")).toBeVisible();
    await expect.element(page.getByText("Home Linux")).toBeVisible();
    await page.getByRole("menuitemradio", { name: /Slack/ }).click();
    await expect
      .element(screen.getByRole("button", { name: "Channel" }))
      .toHaveTextContent("Slack");
    localStorage.clear();
  });
});
