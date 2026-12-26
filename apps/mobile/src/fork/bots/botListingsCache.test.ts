import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { BotSummary } from "@t3tools/fork-client/bots";
import { beforeEach, expect, it, vi } from "vite-plus/test";

const disk = vi.hoisted(() => ({ exists: true, text: "{}" }));
vi.mock("expo-file-system", () => ({
  Paths: { cache: "cache" },
  File: class {
    get exists() {
      return disk.exists;
    }
    textSync() {
      return disk.text;
    }
  },
}));
vi.mock("../../lib/atomic-file", () => ({ writeFileAtomically: vi.fn(async () => {}) }));

const validBot = (overrides: Partial<BotSummary> = {}): BotSummary =>
  ({
    id: "bot_1",
    name: "Release",
    sortIndex: 0,
    modelSelection: { instanceId: "claude", model: "claude-sonnet" },
    working: false,
    paused: false,
    lastMessage: null,
    unread: 0,
    questions: 0,
    workThreadId: "fork-bot_1",
    memoryThreadId: "fork-bot-memory_1",
    ...overrides,
  }) as BotSummary;

beforeEach(() => {
  vi.resetModules();
  disk.exists = true;
  disk.text = "{}";
});

it("hydrates valid cached bot summaries and ignores corrupt entries", async () => {
  const bot = validBot();
  disk.text = JSON.stringify({
    env1: [bot, { id: "broken" }],
    env2: [{ id: "only-broken" }],
    env3: "not-an-array",
  });
  const { readCachedBotListings } = await import("./botListingsCache");
  const loaded = readCachedBotListings();
  expect(Array.from(loaded.entries())).toEqual([["env1", [bot]]]);
});

it("round-trips shortcut summaries and rejects malformed optional thread data", async () => {
  const bot = validBot({
    managedThreadIds: ["worker"],
    shortcuts: [
      {
        threadId: "worker",
        projectId: "app",
        itemId: 1,
        routineId: null,
        follow: "now",
        status: "idle",
        itemActive: true,
        held: false,
      },
    ],
  });
  disk.text = JSON.stringify({
    env1: [bot, { ...bot, managedThreadIds: "worker" }, { ...bot, shortcuts: [null] }],
  });
  const { readCachedBotListings } = await import("./botListingsCache");
  expect(Array.from(readCachedBotListings().entries())).toEqual([["env1", [bot]]]);
});

it("returns an empty map when the cache file is missing or unreadable JSON", async () => {
  const { readCachedBotListings } = await import("./botListingsCache");
  disk.exists = false;
  expect(readCachedBotListings().size).toBe(0);
  disk.exists = true;
  disk.text = "{bad json";
  expect(readCachedBotListings().size).toBe(0);
});

it("coalesces concurrent writes in order so the latest snapshot always wins", async () => {
  const { writeFileAtomically } = await import("../../lib/atomic-file");
  const resolvers: Array<() => void> = [];
  const written: string[] = [];
  let onSecondWrite: (() => void) | undefined;
  const secondStarted = new Promise<void>((resolve) => {
    onSecondWrite = resolve;
  });
  vi.mocked(writeFileAtomically).mockImplementation(async (_file, content) => {
    written.push(typeof content === "string" ? content : new TextDecoder().decode(content));
    if (written.length === 2) onSecondWrite?.();
    await new Promise<void>((resolve) => {
      resolvers.push(resolve);
    });
  });

  const { writeCachedBotListings } = await import("./botListingsCache");
  const env = "env1" as EnvironmentId;
  writeCachedBotListings(new Map([[env, [validBot({ name: "First" })]]]));
  writeCachedBotListings(new Map([[env, [validBot({ name: "Second" })]]]));
  writeCachedBotListings(new Map([[env, [validBot({ name: "Third" })]]]));

  expect(written).toHaveLength(1);
  expect(JSON.parse(written[0]!)).toMatchObject({ env1: [{ name: "First" }] });

  resolvers.shift()!();
  await secondStarted;

  expect(written).toHaveLength(2);
  expect(JSON.parse(written[1]!)).toMatchObject({ env1: [{ name: "Third" }] });

  resolvers.shift()!();
});
