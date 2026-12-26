import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { BotSummary } from "@t3tools/fork-client/bots";
import { File, Paths } from "expo-file-system";

import { writeFileAtomically } from "../../lib/atomic-file";

const cacheFile = () => new File(Paths.cache, "fork-bots-cache.json");

function isValidShortcut(value: unknown): boolean {
  if (typeof value !== "object" || value === null) return false;
  const shortcut = value as Record<string, unknown>;
  return (
    typeof shortcut.threadId === "string" &&
    typeof shortcut.projectId === "string" &&
    (shortcut.itemId === null || typeof shortcut.itemId === "number") &&
    (shortcut.routineId === null || typeof shortcut.routineId === "number") &&
    (shortcut.follow === "now" ||
      shortcut.follow === "attention" ||
      shortcut.follow === "routine") &&
    typeof shortcut.status === "string" &&
    typeof shortcut.itemActive === "boolean" &&
    typeof shortcut.held === "boolean"
  );
}

function isValidBotSummary(value: unknown): value is BotSummary {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as Record<string, unknown>;
  const model = candidate.modelSelection as Record<string, unknown> | null | undefined;
  const last = candidate.lastMessage as Record<string, unknown> | null | undefined;
  return (
    typeof candidate.id === "string" &&
    typeof candidate.name === "string" &&
    typeof candidate.working === "boolean" &&
    typeof candidate.paused === "boolean" &&
    typeof candidate.unread === "number" &&
    typeof candidate.questions === "number" &&
    (candidate.sortIndex === null || typeof candidate.sortIndex === "number") &&
    (candidate.workThreadId === null || typeof candidate.workThreadId === "string") &&
    (candidate.memoryThreadId === null || typeof candidate.memoryThreadId === "string") &&
    (candidate.managedThreadIds === undefined ||
      (Array.isArray(candidate.managedThreadIds) &&
        candidate.managedThreadIds.every((id) => typeof id === "string"))) &&
    (candidate.shortcuts === undefined ||
      (Array.isArray(candidate.shortcuts) && candidate.shortcuts.every(isValidShortcut))) &&
    (last === null ||
      (typeof last === "object" &&
        last !== undefined &&
        typeof last.role === "string" &&
        typeof last.text === "string" &&
        typeof last.createdAt === "string")) &&
    typeof model === "object" &&
    model !== null &&
    typeof model.instanceId === "string" &&
    typeof model.model === "string"
  );
}

/**
 * Synchronously reads the last persisted bot summaries per environment so cold launch hides
 * bot work/memory threads and renders the Bots group before the network responds.
 */
export function readCachedBotListings(): ReadonlyMap<EnvironmentId, ReadonlyArray<BotSummary>> {
  const result = new Map<EnvironmentId, ReadonlyArray<BotSummary>>();
  try {
    const file = cacheFile();
    if (!file.exists) return result;
    const parsed: unknown = JSON.parse(file.textSync());
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return result;
    for (const [environmentId, rawBots] of Object.entries(parsed)) {
      if (!Array.isArray(rawBots)) continue;
      const bots = rawBots.filter(isValidBotSummary);
      if (bots.length > 0) result.set(environmentId as EnvironmentId, bots);
    }
  } catch {
    // A corrupt or unreadable cache starts fresh until the next read succeeds.
  }
  return result;
}

let inFlight = false;
let pendingPayload: string | null = null;

async function flushCacheWrite(payload: string) {
  inFlight = true;
  try {
    await writeFileAtomically(cacheFile(), payload);
  } catch {
    // Best-effort cache write; memory state stays current.
  } finally {
    inFlight = false;
    if (pendingPayload !== null) {
      const next = pendingPayload;
      pendingPayload = null;
      void flushCacheWrite(next);
    }
  }
}

/** Serializes atomic writes so rapid multi-environment updates never land out of order. */
export function writeCachedBotListings(
  entries: ReadonlyMap<EnvironmentId, ReadonlyArray<BotSummary>>,
): void {
  const payload = JSON.stringify(Object.fromEntries(entries));
  if (inFlight) {
    pendingPayload = payload;
    return;
  }
  void flushCacheWrite(payload);
}
