import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it } from "vite-plus/test";

import {
  botThreadMentionTriggerKey,
  detectBotThreadMentionTrigger,
  insertBotThreadMention,
  stepBotThreadMentionHighlight,
} from "./botThreadMentions";

const ENV_A = EnvironmentId.make("env-a");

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
