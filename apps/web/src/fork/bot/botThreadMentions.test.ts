import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  botThreadMentionTriggerKey,
  detectBotThreadMentionTrigger,
  insertBotThreadMention,
  matchBotThreadMentions,
  stepBotThreadMentionHighlight,
  type BotThreadMentionCandidate,
} from "./botThreadMentions";

const ENV_A = EnvironmentId.make("env-a");
const ENV_B = EnvironmentId.make("env-b");

function makeCandidate(
  overrides: Omit<Partial<BotThreadMentionCandidate>, "threadId"> & {
    threadId: string;
    title: string;
  },
): BotThreadMentionCandidate {
  return {
    environmentId: ENV_A,
    updatedAt: "2026-11-30T10:00:00.000Z",
    ...overrides,
    threadId: ThreadId.make(overrides.threadId),
  };
}

describe("detectBotThreadMentionTrigger", () => {
  it("detects @ at start of input or after whitespace", () => {
    expect(detectBotThreadMentionTrigger("@", 1)).toEqual({
      query: "",
      rangeStart: 0,
      rangeEnd: 1,
    });
    expect(detectBotThreadMentionTrigger("check @t3-abc", 13)).toEqual({
      query: "t3-abc",
      rangeStart: 6,
      rangeEnd: 13,
    });
  });

  it("ignores non-@ triggers and mid-word @", () => {
    expect(detectBotThreadMentionTrigger("hello", 5)).toBeNull();
    expect(detectBotThreadMentionTrigger("/help", 5)).toBeNull();
    expect(detectBotThreadMentionTrigger("user@example.com", 16)).toBeNull();
  });

  it("produces stable keys for dismissal tracking", () => {
    const trigger = detectBotThreadMentionTrigger("hi @abc", 7)!;
    expect(botThreadMentionTriggerKey(trigger)).toBe("3:7:abc");
  });
});

describe("matchBotThreadMentions", () => {
  const candidates: BotThreadMentionCandidate[] = [
    makeCandidate({
      threadId: "thread-100",
      title: "Fix login bug",
      updatedAt: "2026-11-30T09:00:00.000Z",
    }),
    makeCandidate({
      threadId: "thread-1000",
      title: "Refactor auth",
      updatedAt: "2026-11-30T11:00:00.000Z",
    }),
    makeCandidate({
      threadId: "other-thread-100",
      title: "thread-100 follow-up",
      updatedAt: "2026-11-30T12:00:00.000Z",
    }),
    makeCandidate({
      environmentId: ENV_B,
      threadId: "remote-1",
      title: "Fix login bug on remote",
      updatedAt: "2026-11-30T13:00:00.000Z",
    }),
    makeCandidate({
      threadId: "archived-1",
      title: "Old archived thread",
      updatedAt: "2026-11-30T14:00:00.000Z",
      archived: true,
    }),
    makeCandidate({
      threadId: "subagent-1",
      title: "Subagent work",
      updatedAt: "2026-11-30T15:00:00.000Z",
      isSubagent: true,
    }),
  ];

  it("prioritizes exact ID match, then ID prefix, then ID substring, then title", () => {
    const matches = matchBotThreadMentions(candidates, "thread-100", { environmentId: ENV_A });
    expect(matches.map((m) => m.threadId)).toEqual([
      "thread-100",
      "thread-1000",
      "other-thread-100",
    ]);
  });

  it("matches by title case-insensitively and prefers current environment on tie", () => {
    const matches = matchBotThreadMentions(candidates, "fix login", { environmentId: ENV_A });
    expect(matches.map((m) => m.threadId)).toEqual(["thread-100", "remote-1"]);
  });

  it("hides archived and subagent threads on empty query and sorts current env + recent first", () => {
    const matches = matchBotThreadMentions(candidates, "", { environmentId: ENV_A });
    expect(matches.map((m) => m.threadId)).toEqual([
      "other-thread-100",
      "thread-1000",
      "thread-100",
      "remote-1",
    ]);
  });

  it("still finds archived or subagent threads when queried by ID", () => {
    expect(
      matchBotThreadMentions(candidates, "archived-1", { environmentId: ENV_A }).map(
        (m) => m.threadId,
      ),
    ).toEqual(["archived-1"]);
    expect(
      matchBotThreadMentions(candidates, "subagent-1", { environmentId: ENV_A }).map(
        (m) => m.threadId,
      ),
    ).toEqual(["subagent-1"]);
  });

  it("respects the limit option", () => {
    const matches = matchBotThreadMentions(candidates, "", { environmentId: ENV_A, limit: 2 });
    expect(matches).toHaveLength(2);
  });
});

describe("insertBotThreadMention", () => {
  it("replaces @query with a hosted markdown thread link and trailing space", () => {
    const text = "Please check @thread-100";
    const trigger = detectBotThreadMentionTrigger(text, text.length)!;
    const inserted = insertBotThreadMention(
      text,
      trigger,
      {
        environmentId: ENV_A,
        threadId: ThreadId.make("thread-100"),
        title: "Fix login bug",
      },
      "https://app.t3.codes",
    );
    expect(inserted.text).toBe(
      "Please check [Fix login bug](https://app.t3.codes/threads/env-a/thread-100) ",
    );
    expect(inserted.expandedCursor).toBe(inserted.text.length);
  });

  it("does not leave a double space when inserting before an existing space", () => {
    const text = "See @thr next";
    const trigger = detectBotThreadMentionTrigger(text, 8)!;
    const inserted = insertBotThreadMention(
      text,
      trigger,
      {
        environmentId: ENV_A,
        threadId: ThreadId.make("thr-1"),
        title: "Demo",
      },
      "https://app.t3.codes",
    );
    expect(inserted.text).toBe("See [Demo](https://app.t3.codes/threads/env-a/thr-1) next");
  });
});

describe("stepBotThreadMentionHighlight", () => {
  const items = [{ id: "a" }, { id: "b" }, { id: "c" }];

  it("cycles forward and backward with wrap-around", () => {
    expect(stepBotThreadMentionHighlight(items, null, "ArrowDown")).toBe("a");
    expect(stepBotThreadMentionHighlight(items, null, "ArrowUp")).toBe("c");
    expect(stepBotThreadMentionHighlight(items, "a", "ArrowDown")).toBe("b");
    expect(stepBotThreadMentionHighlight(items, "c", "ArrowDown")).toBe("a");
    expect(stepBotThreadMentionHighlight(items, "a", "ArrowUp")).toBe("c");
    expect(stepBotThreadMentionHighlight([], "a", "ArrowDown")).toBeNull();
  });
});
