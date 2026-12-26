import type { AssistantCitation } from "@t3tools/contracts/assistantCitations";
import { EnvironmentId, MessageId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { parseAssistantCitationHref } from "@t3tools/shared/assistantCitations";
import { expect, it } from "vite-plus/test";

import { appendBotCitation } from "./botCitation";

const citation: AssistantCitation = {
  version: 1,
  environmentId: EnvironmentId.make("env"),
  threadId: ThreadId.make("bot-1"),
  messageId: MessageId.make("post-1"),
  text: "ship it",
  start: 4,
  end: 11,
  prefix: "Now ",
  suffix: ".",
};

it("appends a quote the composer reads back, spaced from the draft before it", () => {
  const empty = appendBotCitation("", citation);
  expect(empty).toMatch(/^\[Assistant quote\]\(t3-citation:[^)]+\) $/);
  const href = /\((t3-citation:[^)]+)\)/.exec(empty ?? "")?.[1] ?? "";
  expect(parseAssistantCitationHref(href)).toEqual(citation);

  expect(appendBotCitation("Agreed", citation)).toBe(`Agreed ${empty}`);
  expect(appendBotCitation("Agreed\n", citation)).toBe(`Agreed\n${empty}`);
});

it("refuses a quote that would push the draft past what a send accepts", () => {
  expect(appendBotCitation("x".repeat(120_000), citation)).toBeNull();
});
