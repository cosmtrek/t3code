import { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { mergeBotListings, type BotSummary } from "@t3tools/fork-client/bots";
import { expect, it } from "vite-plus/test";

import { botSidebarScope, botSidebarState } from "./botSidebar";

const local = EnvironmentId.make("local");
const remote = EnvironmentId.make("remote");
const nowMs = Date.parse("2026-12-15T10:00:00Z");
const bot: BotSummary = {
  id: "release",
  name: "Release",
  sortIndex: 0,
  modelSelection: { instanceId: ProviderInstanceId.make("claude"), model: "sonnet" },
  working: false,
  paused: false,
  lastMessage: null,
  unread: 0,
  questions: 0,
  workThreadId: null,
  memoryThreadId: null,
  shortcuts: ["worker", "outside"].map((id) => ({
    threadId: id,
    projectId: id === "worker" ? "app" : "other",
    itemId: 1,
    routineId: null,
    follow: "now",
    status: "idle",
    itemActive: true,
    held: false,
  })),
};
const localListing = { environmentId: local, label: "Laptop", bots: [bot] };
const remoteListing = { environmentId: remote, label: "Remote", bots: [bot] };

it("finds a visible Bots header without any thread rows and hides it during search", () => {
  const listings = [localListing, remoteListing];
  const projectRefs = [{ environmentId: local, projectId: ProjectId.make("app") }];
  expect(botSidebarScope(listings, false, null, projectRefs)).toEqual({
    listings: [localListing],
    allowedProjectKeys: new Set(["local:app"]),
  });
  expect(botSidebarScope(listings, false, remote, projectRefs).listings).toEqual([]);
  expect(botSidebarScope(listings, true, null, projectRefs).listings).toEqual([]);
});

it("temporarily reveals the selected shortcut and its ancestors within the project scope", () => {
  const args = {
    listings: mergeBotListings([localListing]),
    shells: new Map([
      ["local:worker", { status: "running" }],
      ["local:outside", { status: "failed" }],
    ]),
    blocked: () => null,
    allowedProjectKeys: new Set(["local:app"]),
    nowMs,
    preferredCollapsed: true,
  };
  const selected = botSidebarState({ ...args, selectedThreadKey: "local:worker" });
  expect(selected.collapsed).toBe(false);
  expect(selected.rows[0]).toMatchObject({
    revealShortcuts: true,
    shortcutRows: [{ selected: true, status: "working" }],
  });

  for (const selectedThreadKey of ["local:outside", "remote:worker", null]) {
    const result = botSidebarState({ ...args, selectedThreadKey });
    expect(result.collapsed).toBe(true);
    expect(result.rows[0]).toMatchObject({
      revealShortcuts: false,
      shortcutRows: [{ selected: false, status: "working" }],
    });
  }
});

it.each([
  [{ hasPendingApprovals: true }, "attention", { kind: "blocked", status: "approval" }],
  [{ hasPendingUserInput: true }, "attention", { kind: "blocked", status: "input" }],
  [{ status: "failed" }, "failed", { kind: "blocked", status: "failed" }],
  [{ status: "running" }, "working", { kind: "working" }],
] as const)(
  "rolls live shortcut state %j up to the Bot and the collapsed header",
  (shell, dot, status) => {
    const args = {
      listings: mergeBotListings([localListing]),
      shells: new Map([["local:worker", shell]]),
      blocked: () => null,
      selectedThreadKey: null,
      preferredCollapsed: true,
      nowMs,
    };
    const inScope = botSidebarState({ ...args, allowedProjectKeys: new Set(["local:app"]) });
    expect(inScope.attention).toBe(dot);
    expect(inScope.rows[0]?.status).toEqual(status);
    const outsideScope = botSidebarState({ ...args, allowedProjectKeys: new Set(["local:other"]) });
    expect(outsideScope.attention).toBeUndefined();
    expect(outsideScope.rows[0]?.shortcutRows).toEqual([]);
    expect(outsideScope.rows[0]?.hasBlockedOutsideScope).toBe(dot === "attention");
    expect(outsideScope.rows[0]?.blockedOutsideScopeProjectIds).toEqual(
      dot === "attention" ? ["app"] : [],
    );
  },
);
