import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { expect, it } from "vite-plus/test";

import {
  DEFAULT_BOT_WORKSPACE_VIEW,
  botWorkspaceKey,
  useBotWorkspaceStore,
  withoutMissingThread,
} from "./botWorkspaceStore";

it("migrates legacy saved tabs with a Work fallback and preserves stack and panel state", async () => {
  const { storage, name } = useBotWorkspaceStore.persist.getOptions();
  const previous = useBotWorkspaceStore.getState().byBot;
  const legacyThread = scopeThreadRef(EnvironmentId.make("env"), ThreadId.make("t1"));
  try {
    await storage!.setItem(name!, {
      state: {
        byBot: {
          items: { surface: "file", page: "items", threadTab: null, doneShown: true },
          library: { surface: "page", page: "library", threadTab: null, doneShown: true },
          unknown: { surface: "page", page: "unknown", threadTab: null, doneShown: true },
          work: { surface: "thread", page: "work", threadTab: legacyThread, doneShown: true },
          profile: {
            surface: "page",
            page: "profile",
            threadTab: null,
            doneShown: true,
            settingsShown: true,
          },
        },
      },
      version: 0,
    });
    await useBotWorkspaceStore.persist.rehydrate();

    expect(useBotWorkspaceStore.getState().byBot).toEqual({
      items: { ...DEFAULT_BOT_WORKSPACE_VIEW, page: "work", doneShown: true },
      library: { ...DEFAULT_BOT_WORKSPACE_VIEW, page: "work", doneShown: true },
      unknown: { ...DEFAULT_BOT_WORKSPACE_VIEW, page: "work", doneShown: true },
      work: {
        ...DEFAULT_BOT_WORKSPACE_VIEW,
        page: "work",
        doneShown: true,
        stack: [{ kind: "thread", target: legacyThread }],
      },
      profile: {
        ...DEFAULT_BOT_WORKSPACE_VIEW,
        page: "profile",
        doneShown: true,
        settingsShown: true,
      },
    });
  } finally {
    useBotWorkspaceStore.setState({ byBot: previous });
  }
});

it("manages unified detail stack, recent files cap, and missing-thread fallback", () => {
  const previous = useBotWorkspaceStore.getState().byBot;
  const key = botWorkspaceKey(EnvironmentId.make("env"), "bot-1");
  const threadTarget = scopeThreadRef(EnvironmentId.make("env"), ThreadId.make("t-worker"));
  try {
    useBotWorkspaceStore.setState({ byBot: {} });
    const store = useBotWorkspaceStore.getState();

    store.pushDetail(key, { kind: "thread", target: threadTarget });
    store.pushDetail(key, {
      kind: "file",
      relativePath: "a.ts",
      revealLine: 4,
      revealRequestId: 1,
    });
    store.pushDetail(key, {
      kind: "file",
      relativePath: "a.ts",
      revealLine: 12,
      revealRequestId: 2,
    });
    expect(useBotWorkspaceStore.getState().byBot[key]?.stack).toEqual([
      { kind: "thread", target: threadTarget },
      { kind: "file", relativePath: "a.ts", revealLine: 12, revealRequestId: 2 },
    ]);

    for (const file of ["b.ts", "c.ts", "d.ts", "e.ts", "f.ts"]) {
      store.replaceTop(key, { kind: "file", relativePath: file, revealRequestId: 3 });
    }
    expect(
      useBotWorkspaceStore.getState().byBot[key]?.recentFiles.map((f) => f.relativePath),
    ).toEqual(["f.ts", "e.ts", "d.ts", "c.ts", "b.ts"]);

    store.popDetail(key);
    expect(useBotWorkspaceStore.getState().byBot[key]?.stack).toEqual([
      { kind: "thread", target: threadTarget },
    ]);

    const fallback = withoutMissingThread(useBotWorkspaceStore.getState().byBot[key]!, true);
    expect(fallback.stack).toEqual([]);
    expect(fallback.page).toBe("work");
  } finally {
    useBotWorkspaceStore.setState({ byBot: previous });
  }
});
