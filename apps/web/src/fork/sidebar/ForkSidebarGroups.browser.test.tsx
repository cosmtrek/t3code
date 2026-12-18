import {
  EnvironmentId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  RunId,
  ThreadId,
} from "@t3tools/contracts";
import { minuteTick } from "@t3tools/client-runtime/clock";
import { sourceControlClientsForEnvironment } from "@t3tools/client-runtime/source-control-clients";
import type { BotSummary } from "@t3tools/fork-client/bots";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../../test/render";
import { useEnvironments, useEnvironmentProviders } from "../../state/environments";
import { useQuietThreadShells } from "../../state/entities";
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
vi.mock("../../state/entities", () => ({ useQuietThreadShells: vi.fn(() => []) }));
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

function botPreviewPopup() {
  return document.querySelector('[data-slot="preview-card-popup"]');
}

function setup(count = 0) {
  vi.mocked(useEnvironmentProviders).mockReset().mockReturnValue(new Map());
  vi.mocked(useQuietThreadShells).mockReset().mockReturnValue([]);
  vi.mocked(useBotListings).mockReset().mockReturnValue([]);
  removeLocalStorageItem("t3code:fork-sidebar-bots-collapsed");
  removeLocalStorageItem("t3code:fork-sidebar-inbox-collapsed");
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
            name: "Channel",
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
                lastActivityAt: "2026-11-28T00:00:00Z",
                lastMessage: null,
                unread: true,
                mentioned: false,
                readThroughAt: null,
                muted: false,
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

it("counts and opens in-scope workers in the preview while flagging blocked work elsewhere", async () => {
  setup();
  const local = worker("local-worker", { title: "In-scope worker", hasPendingApprovals: true });
  const outside = worker("outside-worker", {
    projectId: otherProjectId,
    title: "Out-of-scope worker",
    hasPendingApprovals: true,
  });
  vi.mocked(useQuietThreadShells).mockReturnValue([local, outside]);
  await using screen = await render(
    <ForkSidebarGroups
      bots={[{ environmentId, label: "Remote machine", bots: [botWithWorkers([local, outside])] }]}
      projectScope={[{ memberProjectRefs: [{ environmentId, projectId }] }]}
    />,
  );
  const row = screen.getByRole("button", { name: /^Release watcher(?! shortcuts)/ });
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
  await expect.poll(() => botPreviewPopup()).not.toBeNull();
  const preview = page.elementLocator(botPreviewPopup()!);
  await expect.element(preview.getByText("Waiting in another project")).toBeVisible();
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

it("toggles whole headers and keeps their action buttons independent", async () => {
  setup();
  await using screen = await render(
    <ForkSidebarGroups
      bots={[{ environmentId, label: "Remote machine", bots: [bot] }]}
      projectScope={[]}
    />,
  );
  const bots = screen.getByRole("button", { name: /^Bots/ });
  await bots.click();
  await expect.element(bots).toHaveAttribute("aria-expanded", "false");
  expect(screen.router?.state.location.pathname).toBe("/");
  await screen.getByRole("button", { name: "New bot", exact: true }).click();
  await expect.element(screen.getByRole("dialog", { name: "New bot" })).toBeVisible();
  await expect.element(bots).toHaveAttribute("aria-expanded", "false");
  await bots.click();
  await expect.element(screen.getByText("You: Check the release", { exact: true })).toBeVisible();
  const inbox = screen.getByRole("button", { name: /^Inbox/ });
  await inbox.click();
  await expect.element(inbox).toHaveAttribute("aria-expanded", "false");
  await screen.getByRole("button", { name: "Open Inbox", exact: true }).click();
  await expect.poll(() => screen.router?.state.location.pathname).toBe("/inbox");
  await expect.element(inbox).toHaveAttribute("aria-expanded", "false");
});

it.each([0, 1, SIDEBAR_INBOX_ROWS, SIDEBAR_INBOX_ROWS + 1])(
  "offers the complete inbox at the correct boundary: %s",
  async (count) => {
    setup(count);
    await using screen = await render(<ForkSidebarGroups bots={[]} projectScope={[]} />);
    const footer = screen.getByRole("button", {
      name: count === 0 ? "All caught up" : "1 more",
      exact: true,
    });
    if (count === 0 || count > SIDEBAR_INBOX_ROWS) {
      await footer.click();
      await expect.poll(() => screen.router?.state.location.pathname).toBe("/inbox");
    } else {
      await expect.element(footer).not.toBeInTheDocument();
      await expect
        .element(screen.getByRole("button", { name: "All caught up", exact: true }))
        .not.toBeInTheDocument();
    }
  },
);

it("reveals full bot context on hover even when its provider is unavailable", async () => {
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
  await row.hover();
  await expect.poll(() => botPreviewPopup()).not.toBeNull();
  const tooltip = page.elementLocator(botPreviewPopup()!);
  await expect.element(tooltip).toBeVisible();
  await expect
    .element(tooltip.getByText("Remote machine with a long full environment name"))
    .toBeVisible();
  await expect.element(tooltip.getByText("full-model-name")).toBeVisible();
  await expect.element(tooltip.getByText("Paused", { exact: true })).toBeVisible();
  await expect.element(tooltip.getByText(`You: ${text}`, { exact: true })).toBeVisible();
});

it("resolves the provider within the bot's environment and keeps its icon beside the preview", async () => {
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
      bots={[{ environmentId, label: "Remote machine", bots: [bot] }]}
      projectScope={[]}
    />,
  );
  const row = screen.getByRole("button", { name: /Release watcher/ });
  expect(row.element().querySelector("[data-provider-accent-color]")).not.toBeNull();
  await row.hover();
  await expect.poll(() => botPreviewPopup()).not.toBeNull();
  const tooltip = page.elementLocator(botPreviewPopup()!);
  await expect.element(tooltip.getByText(/Remote model/)).toBeVisible();
  await expect.element(tooltip.getByText(/Wrong model/)).not.toBeInTheDocument();
});

it.each([
  { name: "question", changes: { questions: 1 }, previewClass: "text-foreground/85" },
  { name: "unread", changes: { unread: 1 }, previewClass: "text-foreground/85" },
  {
    name: "error",
    changes: { unread: 1, lastMessage: { ...bot.lastMessage!, role: "error" as const } },
    previewClass: "text-error-foreground",
  },
  { name: "empty", changes: { lastMessage: null }, previewClass: "italic" },
  { name: "paused", changes: { paused: true }, previewClass: "text-secondary-label" },
  { name: "working", changes: { working: true }, previewClass: "text-secondary-label" },
])("renders the bot's $name state", async ({ name, changes, previewClass }) => {
  setup();
  await using screen = await render(
    <ForkSidebarGroups
      bots={[{ environmentId, label: "Hidden environment prefix", bots: [{ ...bot, ...changes }] }]}
      projectScope={[]}
    />,
  );
  const preview = screen.getByText(
    name === "empty"
      ? "No messages yet"
      : name === "error"
        ? "Check the release"
        : "You: Check the release",
    { exact: true },
  );
  await expect.element(preview).toHaveClass(previewClass);
  await expect.element(screen.getByText(/Hidden environment prefix/)).not.toBeInTheDocument();
  if (name === "paused")
    await expect
      .element(screen.getByRole("button", { name: /Release watcher/ }))
      .toHaveClass("opacity-60");
  if (name === "working")
    await expect
      .element(screen.getByText("Release watcher", { exact: true }))
      .toHaveClass("text-muted-foreground");
});

it("uses primary for collapsed unread dots, warning for blocked follow-ups, and error for offline channels", async () => {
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

  const inboxHeader = screen.getByRole("button", { name: /^Inbox/ });
  await inboxHeader.click();
  expect(inboxHeader.element().querySelector(".bg-primary")).not.toBeNull();
  expect(inboxHeader.element().querySelector(".bg-warning")).toBeNull();

  // An offline channel surfaces an error dot when collapsed and replaces "All caught up" when expanded.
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
  const erroredHeader = screen.getByRole("button", { name: /^Inbox/ });
  expect(erroredHeader.element().querySelector(".bg-error")).not.toBeNull();
  await erroredHeader.click();
  await expect.element(screen.getByRole("button", { name: "Sign-in needed" })).toBeVisible();
  await expect
    .element(screen.getByRole("button", { name: "All caught up" }))
    .not.toBeInTheDocument();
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
