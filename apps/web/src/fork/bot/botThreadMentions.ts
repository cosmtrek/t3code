import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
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

export interface BotThreadMentionCandidate {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly title: string;
  readonly updatedAt?: string | null | undefined;
  readonly projectName?: string | null | undefined;
  readonly archived?: boolean | undefined;
  readonly isSubagent?: boolean | undefined;
}

export interface BotThreadMentionInsertion {
  readonly text: string;
  readonly expandedCursor: number;
  readonly collapsedCursor: number;
}

const DEFAULT_THREAD_MENTION_LIMIT = 12;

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

function threadMentionMatchRank(
  candidate: BotThreadMentionCandidate,
  normalizedQuery: string,
): number | null {
  const idLower = candidate.threadId.toLowerCase();
  if (idLower === normalizedQuery) return 0;
  if (idLower.startsWith(normalizedQuery)) return 1;
  if (idLower.includes(normalizedQuery)) return 2;

  const titleLower = candidate.title.trim().toLowerCase();
  if (titleLower.startsWith(normalizedQuery)) return 3;
  if (titleLower.includes(normalizedQuery)) return 4;

  const projectLower = candidate.projectName?.trim().toLowerCase() ?? "";
  if (projectLower.length > 0 && projectLower.includes(normalizedQuery)) return 5;

  return null;
}

function compareUpdatedAtDesc(a: string | null | undefined, b: string | null | undefined): number {
  const aTime = a ?? "";
  const bTime = b ?? "";
  if (aTime === bTime) return 0;
  return bTime.localeCompare(aTime);
}

export function matchBotThreadMentions<T extends BotThreadMentionCandidate>(
  candidates: ReadonlyArray<T>,
  query: string,
  options?: {
    readonly environmentId?: EnvironmentId | undefined;
    readonly limit?: number | undefined;
  },
): T[] {
  const limit = options?.limit ?? DEFAULT_THREAD_MENTION_LIMIT;
  if (limit <= 0) return [];

  const preferredEnvironmentId = options?.environmentId;
  const normalizedQuery = query.trim().toLowerCase();

  if (normalizedQuery.length === 0) {
    return candidates
      .filter((candidate) => !candidate.archived && !candidate.isSubagent)
      .toSorted((a, b) => {
        const aSameEnv = a.environmentId === preferredEnvironmentId ? 0 : 1;
        const bSameEnv = b.environmentId === preferredEnvironmentId ? 0 : 1;
        if (aSameEnv !== bSameEnv) return aSameEnv - bSameEnv;
        return compareUpdatedAtDesc(a.updatedAt, b.updatedAt);
      })
      .slice(0, limit);
  }

  const scored: Array<{ candidate: T; rank: number }> = [];
  for (const candidate of candidates) {
    const rank = threadMentionMatchRank(candidate, normalizedQuery);
    if (rank !== null) {
      scored.push({ candidate, rank });
    }
  }

  scored.sort((a, b) => {
    if (a.rank !== b.rank) return a.rank - b.rank;
    const aSameEnv = a.candidate.environmentId === preferredEnvironmentId ? 0 : 1;
    const bSameEnv = b.candidate.environmentId === preferredEnvironmentId ? 0 : 1;
    if (aSameEnv !== bSameEnv) return aSameEnv - bSameEnv;
    const aHidden = a.candidate.archived || a.candidate.isSubagent ? 1 : 0;
    const bHidden = b.candidate.archived || b.candidate.isSubagent ? 1 : 0;
    if (aHidden !== bHidden) return aHidden - bHidden;
    return compareUpdatedAtDesc(a.candidate.updatedAt, b.candidate.updatedAt);
  });

  return scored.slice(0, limit).map((entry) => entry.candidate);
}

export function insertBotThreadMention(
  text: string,
  trigger: BotThreadMentionTrigger,
  thread: Pick<BotThreadMentionCandidate, "environmentId" | "threadId" | "title">,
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
