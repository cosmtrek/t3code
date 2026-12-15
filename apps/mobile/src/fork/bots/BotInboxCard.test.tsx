import { EnvironmentId } from "@t3tools/contracts";
import { sourceControlClientsForEnvironment } from "@t3tools/client-runtime/source-control-clients";
import type { BotChatEvent, BotChatMessage } from "@t3tools/fork-client/bots";
import type { ReactNode } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";

import { tryOpenExternalUrl } from "../../lib/openExternalUrl";
import { forkRequest } from "../forkApi";
import { useWithoutBotWorkThreads } from "./botListings";
import { BotInboxCard } from "./BotInboxCard";

vi.mock("react-native", () => ({
  Platform: { OS: "ios" },
  View: ({ children, className }: { children?: ReactNode; className?: string }) => (
    <div className={className}>{children}</div>
  ),
  Pressable: ({
    accessibilityLabel,
    onPress,
  }: {
    accessibilityLabel: string;
    onPress: () => void;
  }) => <button type="button" aria-label={accessibilityLabel} onClick={onPress} />,
}));
vi.mock("../../components/ui/AppText", () => ({
  AppText: ({ children, numberOfLines }: { children?: ReactNode; numberOfLines?: number }) => (
    <span data-lines={numberOfLines}>{children}</span>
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
