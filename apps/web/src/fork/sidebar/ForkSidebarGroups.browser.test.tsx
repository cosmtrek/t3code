import { EnvironmentId, ProjectId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { minuteTick } from "@t3tools/client-runtime/clock";
import { sourceControlClientsForEnvironment } from "@t3tools/client-runtime/source-control-clients";
import type { BotSummary } from "@t3tools/fork-client/bots";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../../test/render";
import { attachSidebarTree } from "../../lib/sidebarTree";
import { useEnvironments, useEnvironmentProviders } from "../../state/environments";
import { useProjects, useQuietThreadShells } from "../../state/entities";
import { removeLocalStorageItem } from "../../hooks/useLocalStorage";
import { makeThreadFixture } from "../../test-fixtures";
import { refreshBotListing, useBotListings } from "../bot/botListings";
import { forkRequest } from "../forkApiAccess";
import { useInboxOverviews } from "../inbox/useInboxOverviews";
import { ForkSidebarGroups, useBotSidebar } from "./ForkSidebarGroups";
import { SIDEBAR_INBOX_ROWS } from "./sidebarAttention";

vi.mock("../inbox/useInboxOverviews", () => ({ useInboxOverviews: vi.fn() }));
vi.mock("../bot/botListings", () => ({
  refreshBotListing: vi.fn(),
  useBotListings: vi.fn(() => []),
}));
vi.mock("../forkApiAccess", () => ({
  forkRequest: vi.fn(),
  subscribeForkEvents: () => () => undefined,
}));
vi.mock("../../state/session", async (original) => ({
  ...(await original<typeof import("../../state/session")>()),
  useEnvironmentsWithScope: (listings: { environmentId: EnvironmentId }[]) =>
    new Set(listings.map(({ environmentId }) => environmentId)),
}));
vi.mock("../../state/entities", () => ({
  useQuietThreadShells: vi.fn(() => []),
  useProjects: vi.fn(() => []),
}));
vi.mock("../../state/environments", () => ({
  useEnvironmentProviders: vi.fn(),
  useEnvironments: vi.fn(() => ({ environments: [] })),
  useEnvironmentMachines: () => new Map(),
}));
vi.mock("../../components/ui/sidebar", () => ({
  useSidebar: () => ({ isMobile: false, setOpenMobile: vi.fn() }),
}));
vi.mock("../bot/BotsPage", () => ({
  rememberBot: vi.fn(),
  CreateBotDialog: () => (
    <div role="dialog" aria-label="New bot">
      Create a bot
    </div>
  ),
}));

const environmentId = EnvironmentId.make("sidebar-test");
const projectId = ProjectId.make("release-project");
const otherProjectId = ProjectId.make("other-project");
const bot: BotSummary = {
  id: "bot",
  name: "Release watcher",
  sortIndex: null,
  modelSelection: {
    instanceId: ProviderInstanceId.make("missing-provider"),
    model: "full-model-name",
  },
  working: false,
  paused: false,
  lastMessage: { role: "user", text: "Check the release", createdAt: "2026-11-28T00:00:00Z" },
  unread: 0,
  questions: 0,
  workThreadId: null,
  memoryThreadId: null,
};

function previewPopup() {
  return document.querySelector('[data-slot="preview-card-popup"]');
}

function setup(count = 0) {
  vi.mocked(useEnvironmentProviders).mockReset().mockReturnValue(new Map());
  vi.mocked(useQuietThreadShells).mockReset().mockReturnValue([]);
  vi.mocked(useProjects).mockReset().mockReturnValue([]);
  vi.mocked(useBotListings).mockReset().mockReturnValue([]);
  removeLocalStorageItem("t3code:fork-sidebar-bots-collapsed");
  removeLocalStorageItem(`t3code:fork-sidebar-bot-shortcuts-expanded:${environmentId}:${bot.id}`);
  vi.mocked(useInboxOverviews)
    .mockReset()
    .mockReturnValue([
      {
        environmentId,
        label: "Remote machine",
        unreadCount: count,
        channels: [
          {
            id: "channel",
            name: "Feishu",
            kind: "example",
            status: "online",
            statusSince: "2026-11-28T00:00:00Z",
            lastSyncAt: null,
            selfName: null,
            access: { read: true, send: true, stale: false },
            capabilities: [],
            unreadCount: count,
            error: null,
            attention: {
              conversations: Array.from({ length: count }, (_, i) => ({
                id: String(i),
                channelId: "channel",
                kind: "dm",
                name: `Conversation ${i}`,
                lastActivityAt: `2026-11-28T00:${String(i).padStart(2, "0")}:00Z`,
                lastMessage: {
                  id: `msg-${i}`,
                  createdAt: `2026-11-28T00:${String(i).padStart(2, "0")}:00Z`,
                  author: { id: "u1", name: "Alice", isSelf: false },
                  preview: `Preview message ${i}`,
                },
                unread: true,
                mentioned: i === count - 1,
                readThroughAt: null,
                muted: false,
                unreadCount: 2,
              })),
            },
          },
        ],
      },
    ]);
}

function worker(id: string, overrides: Parameters<typeof makeThreadFixture>[0] = {}) {
  return makeThreadFixture({
    environmentId,
    projectId,
    id: ThreadId.make(id),
    title: id,
    runtime: null,
    ...overrides,
  });
}

function botWithWorkers(threads: ReadonlyArray<ReturnType<typeof worker>>) {
  return {
    ...bot,
    managedThreadIds: threads.map(({ id }) => id),
    shortcuts: threads.map(({ id, projectId }) => ({
      threadId: id,
      projectId,
      itemId: 1,
      routineId: null,
      follow: "now",
      status: "running",
      itemActive: true,
      held: false,
    })),
  } satisfies BotSummary;
}

it("keeps grouped, pinned, and currently snoozed workers in the main list and releases workers to search", async () => {
  setup();
  const managed = [
    worker("hidden worker"),
    worker("pinned worker", { pinnedAt: "2026-01-01T00:00:00Z" }),
    worker("grouped worker", { group: { id: "group", name: "Saved" } }),
    worker("snoozed worker", { snoozedUntil: "9999-01-01T00:00:00Z" }),
    worker("expired snooze", { snoozedUntil: "2000-01-01T00:00:00Z" }),
  ];
  const internalWork = worker("internal work");
  const internalMemory = worker("fork-bot-memory_internal");
  const ordinary = worker("ordinary thread");
  const input = [ordinary, ...managed, internalWork, internalMemory];
  vi.mocked(useBotListings).mockReturnValue([
    {
      environmentId,
      label: "Remote machine",
      bots: [{ ...botWithWorkers(managed), workThreadId: internalWork.id }],
    },
  ]);
  function ThreadList({ searching }: { readonly searching: boolean }) {
    const { threads } = useBotSidebar(input, searching);
    return <p>{threads.map(({ title }) => title).join(", ")}</p>;
  }
  await using screen = await render(<ThreadList searching={false} />);
  await expect
    .element(
      screen.getByText("ordinary thread, pinned worker, grouped worker, snoozed worker", {
        exact: true,
      }),
    )
    .toBeVisible();
  await screen.rerender(<ThreadList searching />);
  await expect
    .element(
      screen.getByText(
        "ordinary thread, hidden worker, pinned worker, grouped worker, snoozed worker, expired snooze",
        { exact: true },
      ),
    )
    .toBeVisible();
});

it("places single-line Inbox above Bots, navigates directly to /inbox, and highlights when active", async () => {
  setup(120);
  await using screen = await render(
    <ForkSidebarGroups
      bots={[{ environmentId, label: "Remote machine", bots: [bot] }]}
      projectScope={[]}
    />,
  );
  const inbox = screen.getByRole("button", { name: /^Inbox/ });
  const bots = screen.getByRole("button", { name: /^Bots/ });
  expect(
    inbox.element().compareDocumentPosition(bots.element()) & Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
  await expect.element(inbox).toHaveClass("h-8");
  await expect.element(inbox.getByText("99+", { exact: true })).toBeVisible();
  await expect.element(inbox.getByText("99+", { exact: true })).toHaveClass("bg-primary");
  expect(screen.container.querySelector("hr")).toBeNull();

  await inbox.click();
  await expect.poll(() => screen.router?.state.location.pathname).toBe("/inbox");
  await expect.element(inbox).toHaveAttribute("aria-current", "page");
  await expect.element(inbox).toHaveClass("bg-sidebar-row-active");
});

it("shows top 3 Needs you conversations with approval indicator on Inbox hover and navigates straight to a conversation", async () => {
  setup(SIDEBAR_INBOX_ROWS + 1);
  const approvalThread = worker("approval-thread", { hasPendingApprovals: true });
  vi.mocked(useQuietThreadShells).mockReturnValue([approvalThread]);
  const overview = vi.mocked(useInboxOverviews).mock.results[0]?.value ?? [];
  const overviews = vi.mocked(useInboxOverviews).getMockImplementation()?.() ?? overview;
  const firstOverview = overviews[0] ?? vi.mocked(useInboxOverviews)()[0]!;
  vi.mocked(useInboxOverviews).mockReturnValue([
    {
      ...firstOverview,
      channels: [
        {
          ...firstOverview.channels[0]!,
          attention: {
            ...firstOverview.channels[0]!.attention!,
            followUps: [
              {
                delegationId: "d-approval",
                conversationId: "3",
                threadId: approvalThread.id,
              },
            ],
          },
        },
      ],
    },
  ]);

  await using screen = await render(<ForkSidebarGroups bots={[]} projectScope={[]} />);
  const inbox = screen.getByRole("button", { name: /^Inbox/ });
  expect(inbox.element().querySelector(".bg-warning")).not.toBeNull();

  await inbox.hover();
  await expect.poll(() => previewPopup()).not.toBeNull();
  const popup = page.elementLocator(previewPopup()!);
  await expect.element(popup.getByText("Conversation 3", { exact: true })).toBeVisible();
  await expect.element(popup.getByText("Approval", { exact: true })).toBeVisible();
  await expect.element(popup.getByText("[@you]", { exact: true })).toBeVisible();
  await expect.element(popup.getByText("1 more", { exact: true })).toBeVisible();
  await expect.element(popup.getByRole("button", { name: "Open Inbox" })).toBeVisible();
  await expect.element(popup.getByText("Conversation 0", { exact: true })).not.toBeInTheDocument();

  await popup.getByRole("button", { name: /Conversation 3/ }).click();
  await expect.poll(() => screen.router?.state.location.pathname).toBe("/inbox");
  await expect
    .poll(() => screen.router?.state.location.search)
    .toEqual({
      environmentId,
      channelId: "channel",
      conversationId: "3",
    });

  // Already on /inbox: hovering the active Inbox row should not pop the preview card.
  await expect.poll(() => previewPopup()).toBeNull();
  await inbox.hover();
  await expect.poll(() => previewPopup()).toBeNull();
});

it("surfaces bg-error indicator and channel error in preview when a channel is offline or timed out", async () => {
  setup(0);
  vi.mocked(useInboxOverviews).mockReturnValue([
    {
      environmentId,
      label: "Remote machine",
      unreadCount: 0,
      channels: [
        {
          id: "ch-offline",
          name: "Feishu",
          kind: "http-adapter",
          status: "unreachable",
          statusSince: "2026-11-28T00:00:00Z",
          lastSyncAt: null,
          selfName: null,
          access: { read: false, send: false, stale: true },
          capabilities: [],
          unreadCount: null,
          attention: null,
          error: "Connection refused",
        },
      ],
    },
  ]);

  await using screen = await render(<ForkSidebarGroups bots={[]} projectScope={[]} />);
  const inbox = screen.getByRole("button", { name: /^Inbox/ });
  const errorDot = inbox.element().querySelector(".bg-error");
  expect(errorDot).not.toBeNull();
  expect(errorDot?.getAttribute("aria-label")).toContain("Feishu: Adapter unreachable");

  await inbox.hover();
  await expect.poll(() => previewPopup()).not.toBeNull();
  const popup = page.elementLocator(previewPopup()!);
  await expect.element(popup.getByText("Feishu", { exact: true })).toBeVisible();
  await expect.element(popup.getByText("Adapter unreachable", { exact: true })).toBeVisible();
  await expect.element(popup.getByText("All caught up")).not.toBeInTheDocument();
});

it("keeps the shortcut toggle beside the Bot button and restores both preferences after a thread route", async () => {
  setup();
  const thread = worker("release-worker", { title: "Release worker" });
  vi.mocked(useQuietThreadShells).mockReturnValue([thread]);
  await using screen = await render(
    <ForkSidebarGroups
      bots={[{ environmentId, label: "Remote machine", bots: [botWithWorkers([thread])] }]}
      projectScope={[]}
    />,
  );
  const header = screen.getByRole("button", { name: /^Bots/ });
  const row = screen.getByRole("button", { name: /^Release watcher(?! shortcuts)/ });
  const toggle = screen.getByRole("button", {
    name: "Release watcher shortcuts (1)",
    exact: true,
  });
  const link = screen.getByRole("link", { name: "Release worker" });
  await expect.element(toggle).toHaveAttribute("aria-expanded", "false");
  expect(toggle.element().closest("li")).toBe(row.element().closest("li"));
  expect(toggle.element().closest("button button")).toBeNull();
  (row.element() as HTMLButtonElement).focus();
  await userEvent.tab();
  await expect.element(toggle).toHaveFocus();
  await userEvent.keyboard("{Enter}");
  await expect.element(link).toBeVisible();
  expect(link.element().childElementCount).toBe(1);
  expect(link.element().textContent).toBe("Release worker");
  expect(link.element().closest("li")?.parentElement?.closest("li")).toBe(
    row.element().closest("li"),
  );
  await userEvent.keyboard("{Enter}");
  await expect.element(link).not.toBeInTheDocument();
  await userEvent.keyboard(" ");
  await expect.element(link).toBeVisible();
  await header.click();
  await expect.element(header).toHaveAttribute("aria-expanded", "false");
  await header.click();
  await expect.element(link).toBeVisible();
  await toggle.click();
  await expect.element(toggle).toHaveAttribute("aria-expanded", "false");
  expect(screen.router?.state.location.pathname).toBe("/");
  await header.click();
  await expect.element(header).toHaveAttribute("aria-expanded", "false");

  await screen.router?.navigate({ to: `/${environmentId}/${thread.id}` });
  await expect.element(header).toHaveAttribute("aria-expanded", "true");
  await expect.element(toggle).toHaveAttribute("aria-expanded", "true");
  await expect.element(link).toHaveAttribute("aria-current", "page");
  await expect.element(link).toHaveClass("bg-sidebar-row-active");
  await expect.element(link).toHaveClass("light:ring-1");
  await screen.router?.navigate({ to: "/" });
  await expect.element(header).toHaveAttribute("aria-expanded", "false");
  await header.click();
  await expect.element(toggle).toHaveAttribute("aria-expanded", "false");
});

it("moves a managed worker to the Bot shortcuts when its snooze expires", async () => {
  setup();
  const snoozed = worker("expiring-snooze", { snoozedUntil: "2026-12-15T10:00:00Z" });
  const bots = [{ environmentId, label: "Remote machine", bots: [botWithWorkers([snoozed])] }];
  vi.mocked(useQuietThreadShells).mockReturnValue([snoozed]);
  vi.mocked(useBotListings).mockReturnValue(bots);
  let minute = "2026-12-15T09:59";
  const listeners = new Set<() => void>();
  const getSnapshot = vi.spyOn(minuteTick, "getSnapshot").mockImplementation(() => minute);
  const subscribe = vi.spyOn(minuteTick, "subscribe").mockImplementation((listener) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  });
  const Shelf = () => {
    const { threads } = useBotSidebar([snoozed], false);
    return (
      <>
        <output aria-label="Main list">{threads.length}</output>
        <ForkSidebarGroups bots={bots} projectScope={[]} />
      </>
    );
  };
  try {
    await using screen = await render(<Shelf />);
    await expect.element(screen.getByLabelText("Main list")).toHaveTextContent("1");
    const capsule = screen.getByRole("button", {
      name: "Release watcher shortcuts (1)",
      exact: true,
    });
    await expect.element(capsule).not.toBeInTheDocument();

    minute = "2026-12-15T10:00";
    for (const listener of listeners) listener();
    await expect.element(screen.getByLabelText("Main list")).toHaveTextContent("0");
    await expect.element(capsule).toBeVisible();
  } finally {
    getSnapshot.mockRestore();
    subscribe.mockRestore();
  }
});

it("surfaces a hollow warning ring on the Bot row for blocked work outside scope and names the other project", async () => {
  setup();
  const local = worker("local-worker", { title: "In-scope worker", hasPendingApprovals: true });
  const outside = worker("outside-worker", {
    projectId: otherProjectId,
    title: "Out-of-scope worker",
    hasPendingApprovals: true,
  });
  vi.mocked(useQuietThreadShells).mockReturnValue([local, outside]);
  vi.mocked(useProjects).mockReturnValue([
    {
      environmentId,
      id: otherProjectId,
      title: "Backend API",
    } as ReturnType<typeof useProjects>[number],
  ]);
  await using screen = await render(
    <ForkSidebarGroups
      bots={[{ environmentId, label: "Remote machine", bots: [botWithWorkers([local, outside])] }]}
      projectScope={[{ memberProjectRefs: [{ environmentId, projectId }] }]}
    />,
  );
  const row = screen.getByRole("button", { name: /^Release watcher(?! shortcuts)/ });
  const outsideIndicator = screen.getByRole("img", { name: "Waiting in Backend API" });
  await expect.element(outsideIndicator).toBeVisible();
  expect(outsideIndicator.element().querySelector(".border-warning")).not.toBeNull();

  const capsule = screen.getByRole("button", {
    name: "Release watcher shortcuts (1)",
    exact: true,
  });
  await capsule.click();
  await expect
    .element(screen.getByRole("link", { name: "In-scope worker Approval" }))
    .toBeVisible();
  await expect
    .element(screen.getByRole("link", { name: "Out-of-scope worker" }))
    .not.toBeInTheDocument();
  await capsule.click();
  await row.hover();
  await expect.poll(() => previewPopup()).not.toBeNull();
  const preview = page.elementLocator(previewPopup()!);
  await expect.element(preview.getByText("Waiting in Backend API")).toBeVisible();
  await expect
    .element(preview.getByRole("link", { name: "Out-of-scope worker" }))
    .not.toBeInTheDocument();
  const previewShortcut = preview.getByRole("link", { name: "In-scope worker Approval" });
  await expect.element(previewShortcut).toBeVisible();
  expect(Array.from(previewShortcut.element().children, (child) => child.textContent)).toEqual([
    "In-scope worker",
    "Approval",
  ]);
  await previewShortcut.click();
  await expect
    .poll(() => screen.router?.state.location.pathname)
    .toBe(`/${environmentId}/${local.id}`);
});

it.each([
  {
    changes: { hasPendingApprovals: true },
    held: false,
    rowStatus: "Needs you",
    childStatus: "Approval",
    dot: "needs you",
  },
  {
    changes: { hasPendingUserInput: true },
    held: false,
    rowStatus: "Needs you",
    childStatus: "Input",
    dot: "needs you",
  },
  {
    changes: { pendingGuestMessageCount: 1 },
    held: false,
    rowStatus: "Request",
    childStatus: "Request",
    dot: "needs you",
  },
  { changes: {}, held: true, rowStatus: "Working", childStatus: "Working", dot: "working" },
  {
    changes: {},
    held: false,
    rowStatus: "Failed",
    childStatus: "Failed",
    dot: "failed",
  },
])(
  "shows $childStatus in the expanded shortcut and rolls it up when hidden",
  async ({ changes, held, rowStatus, childStatus, dot }) => {
    setup();
    const thread = worker("worker", {
      ...changes,
      latestRun:
        dot === "failed"
          ? {
              runId: RunId.make("failed-run"),
              status: "failed",
              requestedAt: null,
              startedAt: null,
              completedAt: null,
              assistantMessageId: null,
            }
          : null,
    });
    vi.mocked(useQuietThreadShells).mockReturnValue([thread]);
    const listingBot = botWithWorkers([thread]);
    await using screen = await render(
      <ForkSidebarGroups
        bots={[
          {
            environmentId,
            label: "Remote machine",
            bots: [
              {
                ...listingBot,
                paused: true,
                shortcuts: listingBot.shortcuts.map((shortcut) => ({ ...shortcut, held })),
              },
            ],
          },
        ]}
        projectScope={[]}
      />,
    );
    const row = screen.getByRole("button", { name: /^Release watcher(?! shortcuts)/ });
    await expect.element(row).toHaveAccessibleName(new RegExp(rowStatus));
    const toggle = screen.getByRole("button", { name: "Release watcher shortcuts (1)" });
    await toggle.click();
    await expect.element(row).toHaveAccessibleName(/Paused/);
    await expect.element(row).not.toHaveAccessibleName(new RegExp(rowStatus));
    const link = screen.getByRole("link", { name: `worker ${childStatus}` });
    await expect.element(link).toBeVisible();
    expect(Array.from(link.element().children, (child) => child.textContent)).toEqual([
      "worker",
      childStatus,
    ]);
    const header = screen.getByRole("button", { name: /^Bots/ });
    await header.click();
    await expect.element(header).toHaveAccessibleName(new RegExp(dot));
    await expect.element(link).not.toBeInTheDocument();
  },
);

it("toggles Bots header independently of New bot action and uses bg-primary for collapsed unread dot", async () => {
  setup();
  await using screen = await render(
    <ForkSidebarGroups
      bots={[{ environmentId, label: "Remote machine", bots: [{ ...bot, unread: 3 }] }]}
      projectScope={[]}
    />,
  );
  const bots = screen.getByRole("button", { name: /^Bots/ });
  await bots.click();
  await expect.element(bots).toHaveAttribute("aria-expanded", "false");
  expect(bots.element().querySelector(".bg-primary")).not.toBeNull();
  expect(screen.router?.state.location.pathname).toBe("/");
  await screen.getByRole("button", { name: "New bot", exact: true }).click();
  await expect.element(screen.getByRole("dialog", { name: "New bot" })).toBeVisible();
  await expect.element(bots).toHaveAttribute("aria-expanded", "false");
  await bots.click();
  await expect.element(screen.getByRole("button", { name: /Release watcher/ })).toBeVisible();
});

it("renders all bots directly without a Show more cap", async () => {
  setup();
  vi.mocked(useInboxOverviews).mockReturnValue([]);
  const manyBots = Array.from({ length: 8 }, (_, index) => ({
    ...bot,
    id: `bot-${index}`,
    name: `Bot ${index + 1}`,
    sortIndex: index,
  }));
  await using screen = await render(
    <ForkSidebarGroups
      bots={[{ environmentId, label: "Remote machine", bots: manyBots }]}
      projectScope={[]}
    />,
  );
  for (let i = 1; i <= 8; i++) {
    await expect
      .element(screen.getByRole("button", { name: new RegExp(`Bot ${i}`) }))
      .toBeVisible();
  }
  await expect.element(screen.getByText(/Show more/i)).not.toBeInTheDocument();
});

it("reveals full bot context on hover even for compact 1-line bots when provider is unavailable", async () => {
  setup();
  const text = "Full message detail ".repeat(30);
  await using screen = await render(
    <ForkSidebarGroups
      bots={[
        {
          environmentId,
          label: "Remote machine with a long full environment name",
          bots: [{ ...bot, lastMessage: { ...bot.lastMessage!, text }, paused: true }],
        },
      ]}
      projectScope={[]}
    />,
  );
  const row = screen.getByRole("button", { name: /Release watcher/ });
  await expect.element(row).toHaveClass("h-8");
  await row.hover();
  await expect.poll(() => previewPopup()).not.toBeNull();
  const tooltip = page.elementLocator(previewPopup()!);
  await expect.element(tooltip).toBeVisible();
  await expect
    .element(tooltip.getByText("Remote machine with a long full environment name"))
    .toBeVisible();
  await expect.element(tooltip.getByText("full-model-name")).toBeVisible();
  await expect.element(tooltip.getByText("Paused", { exact: true })).toBeVisible();
  await expect.element(tooltip.getByText(`You: ${text}`, { exact: true })).toBeVisible();
});

it("resolves the provider within the bot's environment and shows its icon on 2-line rows and hover card", async () => {
  setup();
  const provider = {
    instanceId: bot.modelSelection.instanceId,
    driver: ProviderDriverKind.make("codex"),
    displayName: "Remote Codex",
    accentColor: "#123456",
    enabled: true,
    installed: true,
    version: null,
    status: "ready" as const,
    auth: { status: "authenticated" as const },
    checkedAt: "2026-11-28T00:00:00Z",
    models: [
      { slug: bot.modelSelection.model, name: "Remote model", isCustom: false, capabilities: {} },
    ],
    slashCommands: [],
    skills: [],
  };
  vi.mocked(useEnvironmentProviders).mockReturnValue(
    new Map([
      [
        EnvironmentId.make("another-environment"),
        [{ ...provider, models: [{ ...provider.models[0]!, name: "Wrong model" }] }],
      ],
      [environmentId, [provider]],
    ]),
  );
  await using screen = await render(
    <ForkSidebarGroups
      bots={[{ environmentId, label: "Remote machine", bots: [{ ...bot, working: true }] }]}
      projectScope={[]}
    />,
  );
  const row = screen.getByRole("button", { name: /Release watcher/ });
  expect(row.element().querySelector("[data-provider-accent-color]")).not.toBeNull();
  await row.hover();
  await expect.poll(() => previewPopup()).not.toBeNull();
  const tooltip = page.elementLocator(previewPopup()!);
  await expect.element(tooltip.getByText(/Remote model/)).toBeVisible();
  await expect.element(tooltip.getByText(/Wrong model/)).not.toBeInTheDocument();
});

it.each([
  { name: "question", changes: { questions: 1 }, twoLine: true, detailClass: "text-indigo-600" },
  {
    name: "working",
    changes: { working: true },
    twoLine: true,
    detailClass: "text-info-foreground",
  },
  {
    name: "error",
    changes: { unread: 1, lastMessage: { ...bot.lastMessage!, role: "error" as const } },
    twoLine: true,
    detailClass: "text-error-foreground",
  },
  { name: "unread", changes: { unread: 2 }, twoLine: false, detailClass: null },
  { name: "empty", changes: { lastMessage: null }, twoLine: false, detailClass: null },
  { name: "paused", changes: { paused: true }, twoLine: false, detailClass: null },
])(
  "applies adaptive 1-line/2-line density for the bot's $name state",
  async ({ name, changes, twoLine, detailClass }) => {
    setup();
    await using screen = await render(
      <ForkSidebarGroups
        bots={[
          { environmentId, label: "Hidden environment prefix", bots: [{ ...bot, ...changes }] },
        ]}
        projectScope={[]}
      />,
    );
    const row = screen.getByRole("button", { name: /Release watcher/ });
    const previewText = name === "error" ? "Check the release" : "You: Check the release";
    if (twoLine) {
      const preview = screen.getByText(previewText, { exact: true });
      await expect.element(preview).toBeVisible();
      await expect.element(preview).toHaveClass(detailClass!);
    } else {
      await expect.element(row).toHaveClass("h-8");
      await expect.element(screen.getByText(previewText, { exact: true })).not.toBeInTheDocument();
    }
    await expect.element(screen.getByText(/Hidden environment prefix/)).not.toBeInTheDocument();
    if (name === "paused") await expect.element(row).toHaveClass("opacity-60");
    if (name === "working")
      await expect
        .element(screen.getByText("Release watcher", { exact: true }))
        .toHaveClass("text-muted-foreground");
  },
);

it("traverses continuously from Inbox through Bots and expanded shortcuts into Projects/Threads via arrow keys", async () => {
  setup(1);
  const thread = worker("release-worker", { title: "Release worker" });
  vi.mocked(useQuietThreadShells).mockReturnValue([thread]);
  await using screen = await render(
    <div ref={attachSidebarTree}>
      <ForkSidebarGroups
        bots={[{ environmentId, label: "Remote machine", bots: [botWithWorkers([thread])] }]}
        projectScope={[]}
      />
      <ul>
        <li>
          <button type="button" data-sidebar-row="project:demo">
            Demo Project
          </button>
        </li>
      </ul>
    </div>,
  );
  const inbox = screen.getByRole("button", { name: /^Inbox/ });
  const botsHeader = screen.getByRole("button", { name: /^Bots/ });
  const botRow = screen.getByRole("button", { name: /^Release watcher(?! shortcuts)/ });
  const toggle = screen.getByRole("button", {
    name: "Release watcher shortcuts (1)",
    exact: true,
  });
  await toggle.click();
  const shortcut = screen.getByRole("link", { name: "Release worker" });
  const project = screen.getByRole("button", { name: "Demo Project" });

  (inbox.element() as HTMLElement).focus();
  await userEvent.keyboard("{ArrowDown}");
  await expect.element(botsHeader).toHaveFocus();
  await userEvent.keyboard("{ArrowDown}");
  await expect.element(botRow).toHaveFocus();
  await userEvent.keyboard("{ArrowDown}");
  await expect.element(shortcut).toHaveFocus();
  await userEvent.keyboard("{ArrowDown}");
  await expect.element(project).toHaveFocus();
  await userEvent.keyboard("{ArrowUp}");
  await expect.element(shortcut).toHaveFocus();
  await userEvent.keyboard("{ArrowLeft}");
  await expect.element(botRow).toHaveFocus();
});

it("uses primary for collapsed Bots unread dots, warning for blocked follow-ups, and error for offline channels", async () => {
  setup(1);
  await using screen = await render(
    <ForkSidebarGroups
      bots={[{ environmentId, label: "Remote machine", bots: [{ ...bot, unread: 2 }] }]}
      projectScope={[]}
    />,
  );
  const botsHeader = screen.getByRole("button", { name: /^Bots/ });
  await botsHeader.click();
  expect(botsHeader.element().querySelector(".bg-primary")).not.toBeNull();
  expect(botsHeader.element().querySelector(".bg-success")).toBeNull();

  const inboxRow = screen.getByRole("button", { name: /^Inbox/ });
  expect(inboxRow.element().querySelector(".bg-primary")).not.toBeNull();
  expect(inboxRow.element().querySelector(".bg-warning")).toBeNull();

  // An offline channel surfaces an error dot and shows its error in the preview card instead of "All caught up".
  vi.mocked(useInboxOverviews).mockReturnValue([
    {
      environmentId,
      label: "Remote machine",
      unreadCount: 0,
      channels: [
        {
          id: "channel",
          name: "Feishu",
          kind: "example",
          status: "needs_login",
          statusSince: "2026-11-28T00:00:00Z",
          lastSyncAt: null,
          selfName: null,
          access: { read: false, send: false, stale: false },
          capabilities: [],
          unreadCount: null,
          error: "Signed out",
          attention: null,
        },
      ],
    },
  ]);
  await screen.rerender(<ForkSidebarGroups bots={[]} projectScope={[]} />);
  const erroredRow = screen.getByRole("button", { name: /^Inbox/ });
  expect(erroredRow.element().querySelector(".bg-error")).not.toBeNull();
  await erroredRow.hover();
  await expect.poll(() => previewPopup()).not.toBeNull();
  const popup = page.elementLocator(previewPopup()!);
  await expect.element(popup.getByRole("button", { name: /Feishu.*Sign-in needed/ })).toBeVisible();
  await expect.element(popup.getByText("All caught up")).not.toBeInTheDocument();
});

it("narrows bots and inbox to the environments of the chosen projects", async () => {
  setup(1);
  const other = EnvironmentId.make("other-environment");
  const listings = [
    { environmentId, label: "Remote machine", bots: [bot] },
    {
      environmentId: other,
      label: "Other machine",
      bots: [{ ...bot, id: "other", name: "Other bot" }],
    },
  ];
  await using screen = await render(
    <ForkSidebarGroups
      bots={listings}
      projectScope={[{ memberProjectRefs: [{ environmentId: other, projectId }] }]}
    />,
  );
  await expect.element(screen.getByRole("button", { name: /Other bot/ })).toBeVisible();
  await expect
    .element(screen.getByRole("button", { name: /Release watcher/ }))
    .not.toBeInTheDocument();
  await expect.element(screen.getByRole("button", { name: /^Inbox/ })).not.toBeInTheDocument();
});

it("offers no drag while a project scope hides another environment's bots", async () => {
  setup();
  vi.mocked(useInboxOverviews).mockReturnValue([]);
  const other = EnvironmentId.make("other-environment");
  const listings = [
    {
      environmentId,
      label: "Remote machine",
      bots: [bot, { ...bot, id: "second", name: "Second watcher" }],
    },
    { environmentId: other, label: "Other machine", bots: [{ ...bot, name: "Other watcher" }] },
  ];
  await using screen = await render(
    <ForkSidebarGroups
      bots={listings}
      projectScope={[{ memberProjectRefs: [{ environmentId, projectId }] }]}
    />,
  );
  await expect.element(screen.getByRole("button", { name: /Second watcher/ })).toBeVisible();
  expect(
    screen
      .getByRole("button", { name: /(Release|Second) watcher/ })
      .elements()
      .map((element) => element.getAttribute("aria-roledescription")),
  ).toEqual([null, null]);
});

it("opens a clicked bot and optimistically drags bots across environments", async () => {
  setup();
  vi.mocked(useInboxOverviews).mockReturnValue([]);
  vi.mocked(refreshBotListing).mockReset().mockResolvedValue(undefined);
  const saved = Promise.withResolvers<unknown>();
  vi.mocked(forkRequest).mockReset().mockReturnValue(saved.promise);
  const other = EnvironmentId.make("other-environment");
  await using screen = await render(
    <ForkSidebarGroups
      bots={[
        {
          environmentId,
          label: "Remote machine",
          bots: [bot, { ...bot, id: "second", name: "Second watcher" }],
        },
        { environmentId: other, label: "Other machine", bots: [{ ...bot, name: "Other watcher" }] },
      ]}
      projectScope={[]}
    />,
  );
  const first = screen.getByRole("button", { name: /Release watcher/ });
  await first.click();
  await expect
    .poll(() => screen.router?.state.location.search)
    .toEqual({
      environmentId,
      botId: bot.id,
    });

  const middle = screen.getByRole("button", { name: /Second watcher/ }).element();
  const dragged = screen.getByRole("button", { name: /Other watcher/ }).element();
  const start = dragged.getBoundingClientRect();
  const target = middle.getBoundingClientRect();
  const clientX = start.left + start.width / 2;
  const startY = start.top + start.height / 2;
  const targetY = target.top + target.height / 2;
  const mouse = (element: EventTarget, type: string, clientY: number, buttons: number) =>
    element.dispatchEvent(
      new MouseEvent(type, { bubbles: true, cancelable: true, clientX, clientY, buttons }),
    );

  mouse(dragged, "mousedown", startY, 1);
  mouse(document, "mousemove", startY - 8, 1);
  await expect.poll(() => dragged.getAttribute("aria-pressed")).toBe("true");
  mouse(document, "mousemove", targetY, 1);
  await expect
    .poll(() => new DOMMatrixReadOnly(middle.closest("li")?.style.transform || undefined).m42)
    .toBeGreaterThan(0);
  mouse(middle, "mouseup", targetY, 0);
  mouse(dragged, "click", targetY, 0);

  await expect.poll(() => vi.mocked(forkRequest).mock.calls.length).toBe(2);
  expect(forkRequest).toHaveBeenCalledWith(environmentId, "/bots/reorder", {
    method: "POST",
    body: {
      positions: [
        { botId: bot.id, index: 0 },
        { botId: "second", index: 2 },
      ],
    },
  });
  expect(forkRequest).toHaveBeenCalledWith(other, "/bots/reorder", {
    method: "POST",
    body: { positions: [{ botId: bot.id, index: 1 }] },
  });
  const titles = screen.getByText(/^(Release|Second|Other) watcher$/);
  expect(titles.elements().map((element) => element.textContent)).toEqual([
    "Release watcher",
    "Other watcher",
    "Second watcher",
  ]);
  expect(screen.router?.state.location.search).toEqual({ environmentId, botId: bot.id });
  saved.resolve({});
  await expect.poll(() => vi.mocked(refreshBotListing).mock.calls.length).toBe(2);
});

it("keeps Forge descriptors when thread search removes the fork groups and clears on sidebar unmount", async () => {
  const url = "https://forge.example.com/team/repo/changes/42";
  const registry = sourceControlClientsForEnvironment(environmentId);
  vi.mocked(useInboxOverviews).mockReturnValue([]);
  vi.mocked(useEnvironments).mockReturnValue({
    environments: [{ environmentId, connection: { phase: "connected" } }],
  } as ReturnType<typeof useEnvironments>);
  vi.mocked(forkRequest)
    .mockReset()
    .mockResolvedValue([
      {
        instanceId: "fixture",
        label: "Example Forge",
        webAuthorities: ["forge.example.com"],
        sshAuthorities: [],
        defaultCloneTransport: "https",
        repositoryPathHint: "team/repo",
        terminology: {
          shortLabel: "CR",
          shortLabelWithArticle: "a CR",
          singular: "change request",
          plural: "change requests",
        },
        routes: { changeRequestPaths: ["/{repo}/changes/{number}"] },
        actions: [],
      },
    ]);
  function SidebarFixture({ searching }: { readonly searching: boolean }) {
    const { botListings } = useBotSidebar([], searching);
    return searching ? (
      <span>Search results</span>
    ) : (
      <ForkSidebarGroups bots={botListings} projectScope={[]} />
    );
  }
  try {
    await using screen = await render(<SidebarFixture searching={false} />);
    await vi.waitFor(() =>
      expect(registry.parseChangeRequestUrl(url)?.definition.kind).toBe("ext-fixture"),
    );
    await screen.rerender(<SidebarFixture searching />);
    await expect.element(screen.getByText("Search results")).toBeVisible();
    expect(registry.parseChangeRequestUrl(url)?.definition.kind).toBe("ext-fixture");
    expect(forkRequest).toHaveBeenCalledTimes(1);
    await screen.unmount();
    expect(registry.parseChangeRequestUrl(url)).toBeNull();
  } finally {
    vi.mocked(useEnvironments).mockReset();
  }
});
