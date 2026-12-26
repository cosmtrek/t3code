import { RegistryContext } from "@effect/atom-react";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { EnvironmentId, ProjectId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { sourceControlClientsForEnvironment } from "@t3tools/client-runtime/source-control-clients";
import type { BotChatEvent, BotChatMessage, BotSummary } from "@t3tools/fork-client/bots";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import type { ComponentProps, ReactNode } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";

import { tryOpenExternalUrl } from "../../lib/openExternalUrl";
import { environmentThreadShells } from "../../state/threads";
import { makeThreadShellFixture } from "../../test-fixtures";
import { forkRequest } from "../forkApi";
import { writeForkPreference } from "../forkPreferences";
import { useWithoutBotWorkThreads } from "./botListings";
import { BotInboxCard } from "./BotInboxCard";
import { ForkBotsGroup } from "./ForkBotsGroup";

function NativeButton({
  accessibilityLabel,
  accessibilityState,
  children,
  className,
  disabled,
  onPress,
}: {
  accessibilityLabel: string;
  accessibilityState?: { expanded?: boolean; selected?: boolean };
  children?: ReactNode;
  className?: string;
  disabled?: boolean;
  onPress: () => void;
}) {
  return (
    <button
      type="button"
      aria-label={accessibilityLabel}
      aria-expanded={accessibilityState?.expanded}
      className={className}
      disabled={disabled}
      onClick={onPress}
    >
      {children}
    </button>
  );
}

vi.mock("react-native", () => ({
  Platform: { OS: "ios" },
  StyleSheet: { absoluteFill: {} },
  View: ({ children, className, style }: ComponentProps<"div">) => (
    <div className={className} style={style}>
      {children}
    </div>
  ),
  Pressable: NativeButton,
}));
vi.mock("../../components/ui/AppText", () => ({
  AppText: ({
    children,
    className,
    numberOfLines,
  }: ComponentProps<"span"> & { numberOfLines?: number }) => (
    <span className={className} data-lines={numberOfLines}>
      {children}
    </span>
  ),
}));
vi.mock("../../components/ui/AppSymbol", () => ({
  SymbolView: ({ name, tintColorClassName }: { name: string; tintColorClassName?: string }) => (
    <span data-symbol={name} className={tintColorClassName} />
  ),
}));
vi.mock("../../lib/openExternalUrl", () => ({
  tryOpenExternalUrl: vi.fn(async () => true),
}));
vi.mock("@react-navigation/native", () => ({ useNavigationState: () => null }));
vi.mock("gt-react-native", () => ({
  msg: (value: unknown) =>
    typeof value === "string" ? value : (parts: TemplateStringsArray) => parts[0],
  useMessages: () => (message: string) => message,
}));
vi.mock("../../components/ProviderIcon", () => ({ ProviderInstanceIcon: () => null }));
vi.mock("../../components/RelativeTime", () => ({ RelativeTime: () => null }));
vi.mock("../../components/ui/Pane", () => ({ usePaneRole: () => "sidebar" }));
vi.mock("../../components/ui/RowPressable", () => ({ RowPressable: NativeButton }));
vi.mock("../../features/layout/workspace/useSelectWorkspaceDetail", () => ({
  useSelectWorkspaceDetail: () => selectDetail,
}));
vi.mock("../../features/threads/thread-list-items", () => ({
  STATUS_LABEL_BY_STATUS: {
    approval: { label: "Approval" },
    input: { label: "Input" },
    request: { label: "Request" },
    working: { label: "Working" },
    failed: { label: "Failed" },
  },
}));
vi.mock("../../features/threads/use-thread-list-now", () => ({
  useThreadListNow: () => "2026-12-15T10:00:00Z",
}));
vi.mock("../../lib/useUniwindTheme", () => ({
  useUniwindTheme: () => ({ "--color-foreground": "black" }),
}));
vi.mock("../../state/entities", () => ({
  useEnvironmentServerConfig: () => undefined,
  useProjects: () => [],
}));
vi.mock("../../state/threads", () => ({
  environmentThreadShells: {
    hiddenThreadKeysAtom: Atom.make(new Set()),
    quietThreadShellAtom: vi.fn(),
  },
}));
vi.mock("../forkPreferences", () => {
  const values = new Map<string, boolean>();
  const listeners = new Set<() => void>();
  return {
    readForkPreference: (key: string) => values.get(key),
    writeForkPreference: (key: string, value: boolean) => {
      values.set(key, value);
      for (const listener of listeners) listener();
    },
    subscribeForkPreference: (_key: string, listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
});

const selectDetail = vi.fn();
const forgeEnvironment = EnvironmentId.make("mobile-forge-example");

vi.mock("../../state/environments", () => ({
  useEnvironments: () => ({
    environments: [
      {
        environmentId: forgeEnvironment,
        label: "Example host",
        connection: { phase: "connected" },
      },
    ],
  }),
}));
vi.mock("../../state/session", () => ({
  useEnvironmentsWithScope: () => new Set([forgeEnvironment]),
}));
vi.mock("../forkApi", () => ({
  forkRequest: vi.fn(),
  subscribeToForkEvents: () => () => undefined,
}));
vi.mock("./botListingsCache", () => ({
  readCachedBotListings: () => new Map(),
  writeCachedBotListings: () => undefined,
}));

it("opens a Handoff when the adapter supplied a URL and shows confirmed Sent text", () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  using _restore = { [Symbol.dispose]: () => vi.unstubAllGlobals() };
  const container = document.createElement("div");
  const root = createRoot(container);
  using _unmount = { [Symbol.dispose]: () => act(() => root.unmount()) };
  const message = {
    id: "row",
    role: "event",
    text: "The build is ready.",
    createdAt: "2026-12-01T10:00:00Z",
    turnRunId: null,
  } satisfies BotChatMessage;
  const handoff = {
    channelId: "lark",
    conversationId: "builds",
    messageId: "origin",
    kind: "handoff",
    channelName: "Lark",
    conversationName: "Builds",
    instructions: "Check the build.",
  } satisfies BotChatEvent;
  const showHandoff = (event: typeof handoff & { openUrl?: string }) =>
    act(() =>
      root.render(
        <BotInboxCard
          row={{ kind: "handoff", id: message.id, message: { ...message, event } }}
          time="10:00"
        />,
      ),
    );

  showHandoff(handoff);
  const [handoffHeader, handoffBody, handoffFooter] = Array.from(
    container.firstElementChild!.children,
  );
  expect(handoffHeader?.textContent).toBe("Handoff");
  expect(handoffBody?.textContent).toBe("The build is ready.Check the build.");
  expect(handoffFooter?.textContent).toBe("10:00 · Lark · Builds");
  expect(container.querySelector("button")).toBeNull();

  const openUrl = "https://chat.example.com/messages/origin";
  showHandoff({ ...handoff, openUrl });
  act(() =>
    container
      .querySelector<HTMLButtonElement>('button[aria-label="Open original message"]')!
      .click(),
  );
  expect(tryOpenExternalUrl).toHaveBeenCalledWith(openUrl);

  act(() =>
    root.render(
      <BotInboxCard
        row={{
          kind: "sent",
          id: message.id,
          message: {
            ...message,
            event: {
              kind: "sent",
              channelId: handoff.channelId,
              conversationId: handoff.conversationId,
              messageId: "outgoing",
            },
          },
        }}
        time="10:00"
      />,
    ),
  );
  const [sentHeader, sentBody, sentFooter] = Array.from(container.firstElementChild!.children);
  expect(sentHeader?.textContent).toBe("Sent");
  expect(sentHeader?.querySelector('[data-symbol="checkmark"]')?.className).toBe(
    "accent-adaptive-emerald-700-300",
  );
  expect(sentHeader?.querySelector('[class*="bg-adaptive-emerald"]')).toBeNull();
  expect(sentBody?.querySelector("[data-lines='2']")?.textContent).toBe(message.text);
  expect(sentFooter?.textContent).toBe("10:00");
});

it("loads Forge descriptors on mobile before any thread or bot row exists", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  using _restore = { [Symbol.dispose]: () => vi.unstubAllGlobals() };
  const container = document.createElement("div");
  const root = createRoot(container);
  const unmount = () => act(() => root.unmount());
  const registry = sourceControlClientsForEnvironment(forgeEnvironment);
  const url = "https://forge.example.com/team/repo/changes/42";
  vi.mocked(forkRequest)
    .mockReset()
    .mockImplementation((_id, path) =>
      Promise.resolve(
        path === "/bots"
          ? { bots: [] }
          : [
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
            ],
      ),
    );
  function EmptyHomeFixture() {
    const threads = useWithoutBotWorkThreads([]);
    return <span>{threads.length} threads</span>;
  }
  try {
    await act(async () => {
      root.render(<EmptyHomeFixture />);
    });
    expect(container.textContent).toBe("0 threads");
    expect(forkRequest).toHaveBeenCalledWith(
      forgeEnvironment,
      "/forges/descriptors",
      expect.any(Object),
    );
    expect(registry.parseChangeRequestUrl(url)?.definition.kind).toBe("ext-fixture");
  } finally {
    unmount();
  }
  expect(registry.parseChangeRequestUrl(url)).toBeNull();
});

it("hides internal and ungraduated managed rows, while search reveals movable workers", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  using _restore = { [Symbol.dispose]: () => vi.unstubAllGlobals() };
  const container = document.createElement("div");
  const root = createRoot(container);
  using _unmount = { [Symbol.dispose]: () => act(() => root.unmount()) };
  const now = Date.parse("2026-12-15T10:00:00Z");
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(now);
  using _restoreClock = { [Symbol.dispose]: () => vi.useRealTimers() };
  const thread = (id: string) => ({ id, environmentId: forgeEnvironment });
  const threads = [
    thread("work"),
    thread("memory"),
    thread("fork-bot-memory_uncached"),
    { ...thread("fork-bot_uncached"), worktreePath: "/bots/bot_uncached/workspace" },
    thread("worker"),
    { ...thread("pin"), pinnedAt: new Date(now).toISOString() },
    { ...thread("group"), group: { key: "my-group" } },
    { ...thread("snoozed"), snoozedUntil: new Date(now + 60_000).toISOString() },
    { ...thread("expired"), snoozedUntil: new Date(now - 60_000).toISOString() },
    { ...thread("worker"), environmentId: EnvironmentId.make("other-host") },
    thread("ordinary"),
  ];
  vi.mocked(forkRequest)
    .mockReset()
    .mockImplementation((_id, path) =>
      Promise.resolve(
        path === "/bots"
          ? {
              bots: [
                {
                  workThreadId: "work",
                  memoryThreadId: "memory",
                  managedThreadIds: ["worker", "pin", "group", "snoozed", "expired"],
                },
              ],
            }
          : [],
      ),
    );

  function ThreadList({ searching }: { searching: boolean }) {
    return useWithoutBotWorkThreads(threads, searching)
      .map(({ id, environmentId }) => `${environmentId}:${id}`)
      .join("\n");
  }

  await act(async () => {
    root.render(<ThreadList searching={false} />);
  });
  const localIds = () =>
    (container.textContent ?? "")
      .split("\n")
      .filter((key) => key.startsWith(forgeEnvironment))
      .map((key) => key.slice(forgeEnvironment.length + 1));
  expect(localIds()).toEqual(["pin", "group", "snoozed", "ordinary"]);
  expect(container.textContent).toContain("other-host:worker");

  act(() => root.render(<ThreadList searching />));
  expect(localIds()).toEqual(["worker", "pin", "group", "snoozed", "expired", "ordinary"]);
});

it("shows shortcut status once, keeping the collapsed group signal and idle titles clean", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  using _restore = { [Symbol.dispose]: () => vi.unstubAllGlobals() };
  const container = document.createElement("div");
  const root = createRoot(container);
  using _unmount = { [Symbol.dispose]: () => act(() => root.unmount()) };
  const registry = AtomRegistry.make();
  using _registry = { [Symbol.dispose]: () => registry.dispose() };
  const worker = (title: string, state: Partial<EnvironmentThreadShell> = {}) =>
    makeThreadShellFixture({
      id: ThreadId.make(title.toLowerCase()),
      title: title + " worker",
      environmentId: forgeEnvironment,
      ...state,
    });
  const latestRun = (status: "running" | "failed") => ({
    runId: RunId.make(status),
    status,
    requestedAt: null,
    startedAt: null,
    completedAt: null,
    assistantMessageId: null,
  });
  const workers = [
    [worker("Build", { hasPendingApprovals: true }), "Approval"],
    [worker("Review", { hasPendingUserInput: true }), "Input"],
    [worker("Guest", { pendingGuestMessageCount: 1 }), "Request"],
    [worker("Deploy", { latestRun: latestRun("running") }), "Working"],
    [worker("Check", { latestRun: latestRun("failed") }), "Failed"],
    [worker("Notes"), null],
  ] as const;
  const shells = new Map(workers.map(([shell]) => [shell.id, shell]));
  vi.mocked(environmentThreadShells.quietThreadShellAtom).mockImplementation(({ threadId }) =>
    Atom.make<EnvironmentThreadShell | null>(shells.get(threadId) ?? null),
  );
  selectDetail.mockClear();
  writeForkPreference("botsGroupCollapsed", false);
  writeForkPreference(`botShortcutsExpanded:${forgeEnvironment}:release`, false);
  const bot: BotSummary = {
    id: "release",
    name: "Release watcher",
    sortIndex: null,
    modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "test" },
    working: false,
    paused: true,
    lastMessage: null,
    unread: 0,
    questions: 0,
    workThreadId: null,
    memoryThreadId: null,
    shortcuts: workers.map(([shell]) => ({
      threadId: shell.id,
      projectId: shell.projectId,
      itemId: 1,
      routineId: null,
      follow: "now",
      status: "idle",
      itemActive: true,
      held: false,
    })),
  };
  const onSelectThread = vi.fn();
  const listings = [
    { environmentId: forgeEnvironment, label: "Example host", bots: [bot] },
    { environmentId: EnvironmentId.make("other-host"), label: "Other host", bots: [] },
  ];
  const renderGroup = (selectedThreadKey: string | null) =>
    act(() =>
      root.render(
        <RegistryContext value={registry}>
          <ForkBotsGroup
            listings={listings}
            selectedThreadKey={selectedThreadKey}
            onSelectThread={onSelectThread}
          />
        </RegistryContext>,
      ),
    );
  const button = (label: string) =>
    container.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
  const botButton = () =>
    container.querySelector<HTMLButtonElement>(
      'button[aria-label^="Release watcher, Example host"]',
    )!;
  const toggle = () => button("Shortcuts for Release watcher, 6")!;
  const header = () => button("Bots, 1 bot")!;

  await renderGroup(null);
  expect(botButton().getAttribute("aria-label")).toContain("Needs you");
  expect(toggle().getAttribute("aria-expanded")).toBe("false");
  expect(container.querySelector("button button")).toBeNull();
  act(() => toggle().click());
  expect(selectDetail).not.toHaveBeenCalled();
  expect(toggle().getAttribute("aria-expanded")).toBe("true");
  expect(botButton().getAttribute("aria-label")).toContain("Paused");
  expect(botButton().getAttribute("aria-label")).not.toContain("Needs you");
  for (const [shell, label] of workers) {
    const shortcut = button(label ? `${shell.title}, ${label}` : shell.title)!;
    expect(Array.from(shortcut.firstElementChild!.children, (child) => child.textContent)).toEqual(
      label ? [shell.title, label] : [shell.title],
    );
  }
  act(() => button("Notes worker")!.click());
  expect(onSelectThread).toHaveBeenCalledWith(workers[5][0]);
  act(() => header().click());
  expect(header().getAttribute("aria-expanded")).toBe("false");
  expect(header().querySelector(".bg-warning-foreground")).not.toBeNull();
  expect(button("Build worker, Approval")).toBeNull();
  await renderGroup(`${forgeEnvironment}:${workers[0][0].id}`);
  expect(header().getAttribute("aria-expanded")).toBe("true");
  expect(toggle().getAttribute("aria-expanded")).toBe("true");
  expect(toggle().disabled).toBe(true);
  expect(botButton().getAttribute("aria-label")).toContain("Paused");
  expect(button("Build worker, Approval")?.querySelector('[data-lines="1"]')?.className).toContain(
    "text-thread-selected-foreground",
  );
  // Collapsed unread bot uses primary dot rather than success/emerald.
  await act(() =>
    root.render(
      <RegistryContext value={registry}>
        <ForkBotsGroup
          listings={[
            {
              environmentId: forgeEnvironment,
              label: "Example host",
              bots: [
                {
                  ...bot,
                  unread: 2,
                  shortcuts: [],
                  managedThreadIds: [],
                },
              ],
            },
          ]}
          selectedThreadKey={null}
          onSelectThread={onSelectThread}
        />
      </RegistryContext>,
    ),
  );
  expect(header().getAttribute("aria-expanded")).toBe("false");
  expect(header().querySelector(".bg-primary")).not.toBeNull();
  expect(header().querySelector('[class*="bg-adaptive-emerald"]')).toBeNull();
});

it("renders compact one-line quiet bots, expands working bots, and flags blocked work outside project scope", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  using _restore = { [Symbol.dispose]: () => vi.unstubAllGlobals() };
  const container = document.createElement("div");
  const root = createRoot(container);
  using _unmount = { [Symbol.dispose]: () => act(() => root.unmount()) };
  const registry = AtomRegistry.make();
  using _registry = { [Symbol.dispose]: () => registry.dispose() };
  const outsideWorker = makeThreadShellFixture({
    id: ThreadId.make("outside-approval"),
    projectId: ProjectId.make("other-project"),
    title: "Other project worker",
    environmentId: forgeEnvironment,
    hasPendingApprovals: true,
  });
  vi.mocked(environmentThreadShells.quietThreadShellAtom).mockImplementation(({ threadId }) =>
    Atom.make<EnvironmentThreadShell | null>(threadId === outsideWorker.id ? outsideWorker : null),
  );
  writeForkPreference("botsGroupCollapsed", false);
  const quietBot: BotSummary = {
    id: "quiet",
    name: "Quiet bot",
    sortIndex: 0,
    modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5" },
    working: false,
    paused: false,
    lastMessage: { role: "bot", text: "All clear", createdAt: "2026-12-15T10:00:00Z" },
    unread: 2,
    questions: 0,
    workThreadId: null,
    memoryThreadId: null,
    shortcuts: [
      {
        threadId: outsideWorker.id,
        projectId: outsideWorker.projectId,
        itemId: 1,
        routineId: null,
        follow: "now",
        status: "idle",
        itemActive: true,
        held: false,
      },
    ],
  };
  const activeBot: BotSummary = {
    ...quietBot,
    id: "active",
    name: "Active bot",
    sortIndex: 1,
    unread: 0,
    working: true,
    lastMessage: { role: "bot", text: "Running release checks", createdAt: "2026-12-15T10:00:00Z" },
    shortcuts: [],
  };
  await act(() =>
    root.render(
      <RegistryContext value={registry}>
        <ForkBotsGroup
          listings={[
            { environmentId: forgeEnvironment, label: "Example host", bots: [quietBot, activeBot] },
          ]}
          allowedProjectKeys={new Set([`${forgeEnvironment}:app`])}
          selectedThreadKey={null}
          onSelectThread={vi.fn()}
        />
      </RegistryContext>,
    ),
  );
  const quietButton = container.querySelector<HTMLButtonElement>(
    'button[aria-label^="Quiet bot"]',
  )!;
  const activeButton = container.querySelector<HTMLButtonElement>(
    'button[aria-label^="Active bot"]',
  )!;
  expect(quietButton.getAttribute("aria-label")).toContain("Waiting in another project");
  expect(container.textContent).not.toContain("All clear");
  expect(container.textContent).toContain("Running release checks");
  expect(activeButton.getAttribute("aria-label")).toContain("Working");
});
