import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { formatHostedThreadLink } from "@t3tools/shared/threadLinks";

import {
  collapseExpandedComposerCursor,
  detectComposerTrigger,
  extendReplacementRangeForTrailingSpace,
  replaceTextRange,
} from "../../composer-logic";

export interface BotThreadMentionTrigger {
  readonly query: string;
  readonly rangeStart: number;
  readonly rangeEnd: number;
}

export interface BotThreadMentionInsertion {
  readonly text: string;
  readonly expandedCursor: number;
  readonly collapsedCursor: number;
}

export function detectBotThreadMentionTrigger(
  text: string,
  expandedCursor: number,
): BotThreadMentionTrigger | null {
  const trigger = detectComposerTrigger(text, expandedCursor);
  if (!trigger || trigger.kind !== "path") return null;
  return {
    query: trigger.query,
    rangeStart: trigger.rangeStart,
    rangeEnd: trigger.rangeEnd,
  };
}

export function botThreadMentionTriggerKey(trigger: BotThreadMentionTrigger): string {
  return `${trigger.rangeStart}:${trigger.rangeEnd}:${trigger.query}`;
}

export function insertBotThreadMention(
  text: string,
  trigger: BotThreadMentionTrigger,
  thread: {
    readonly environmentId: EnvironmentId;
    readonly threadId: ThreadId;
    readonly title: string;
  },
  hostedAppOrigin?: string,
): BotThreadMentionInsertion {
  const link = formatHostedThreadLink(
    { environmentId: thread.environmentId, threadId: thread.threadId },
    thread.title.trim() || thread.threadId,
    hostedAppOrigin,
  );
  const replacement = `${link} `;
  const rangeEnd = extendReplacementRangeForTrailingSpace(text, trigger.rangeEnd, replacement);
  const next = replaceTextRange(text, trigger.rangeStart, rangeEnd, replacement);
  return {
    text: next.text,
    expandedCursor: next.cursor,
    collapsedCursor: collapseExpandedComposerCursor(next.text, next.cursor),
  };
}

export function stepBotThreadMentionHighlight<T extends { readonly id: string }>(
  items: ReadonlyArray<T>,
  currentId: string | null,
  direction: "ArrowDown" | "ArrowUp",
): string | null {
  if (items.length === 0) return null;
  const currentIndex = currentId === null ? -1 : items.findIndex((item) => item.id === currentId);
  if (currentIndex === -1) {
    return (direction === "ArrowDown" ? items[0] : items[items.length - 1])?.id ?? null;
  }
  const delta = direction === "ArrowDown" ? 1 : -1;
  const nextIndex = (currentIndex + delta + items.length) % items.length;
  return items[nextIndex]?.id ?? null;
}
