import { describe, expect, it } from "vite-plus/test";

import { botStep } from "./botStep";

const step = (status: "running" | "completed") => ({
  id: `turn-item:${status}`,
  threadId: "thread-1",
  runId: "run-1",
  nodeId: "node-1",
  providerThreadId: "provider-thread-1",
  providerTurnId: "provider-turn-1",
  nativeItemRef: null,
  parentItemId: null,
  ordinal: 1,
  status,
  title: null,
  startedAt: "2026-11-28T10:51:04.000Z",
  completedAt: null,
  updatedAt: "2026-11-28T10:51:04.000Z",
  type: "dynamic_tool",
  toolName: "t3-code.t3_thread_list",
  input: { limit: 15, settled: false },
});

describe("botStep", () => {
  it("labels a tool step as the thread feed does, not by its item type", () => {
    expect(botStep(step("running"))?.label).toBe("Listing T3 threads");
  });

  it("keeps the read icon and formats its path relative to the current workspace", () => {
    const read = {
      ...step("completed"),
      toolName: "Read",
      input: { file_path: "/bots/workspace/src/notes.md" },
    };
    expect(botStep(read, "/bots/workspace")).toEqual({ label: "Read src/notes.md", icon: "eye" });
    expect(botStep(read, "/bots/workspace-other")).toEqual({
      label: "Read /bots/workspace/src/notes.md",
      icon: "eye",
    });
  });

  it("has no label for a line without a step", () => {
    expect(botStep(undefined)).toBeNull();
    expect(botStep({ type: "dynamic_tool" })).toBeNull();
  });
});
