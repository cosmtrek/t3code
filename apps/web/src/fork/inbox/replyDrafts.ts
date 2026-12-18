import { useSyncExternalStore } from "react";

import type { Mention } from "../types";
import type { ReplyTarget } from "./ConversationPane";

/** What the reply box held, kept per conversation in this browser so switching away loses nothing. */
export interface SavedReply {
  readonly text: string;
  readonly replyTo: ReplyTarget | null;
}

const REPLY_DRAFT_PREFIX = "t3code:inbox-reply:";

export const replyDraftKey = (environmentId: string, channelId: string, conversationId: string) =>
  `${REPLY_DRAFT_PREFIX}${environmentId}\u0000${channelId}\u0000${conversationId}`;

const channelDraftPrefix = (environmentId: string, channelId: string) =>
  `${REPLY_DRAFT_PREFIX}${environmentId}\u0000${channelId}\u0000`;

let draftVersion = 0;
const draftListeners = new Set<() => void>();

function notifyDraftChange() {
  draftVersion += 1;
  for (const listener of draftListeners) listener();
}

function onStorageEvent(event: StorageEvent) {
  if (event.key === null || event.key.startsWith(REPLY_DRAFT_PREFIX)) {
    notifyDraftChange();
  }
}

function subscribeReplyDrafts(listener: () => void): () => void {
  const first = draftListeners.size === 0;
  draftListeners.add(listener);
  if (first && typeof window !== "undefined") {
    window.addEventListener("storage", onStorageEvent);
  }
  return () => {
    draftListeners.delete(listener);
    if (draftListeners.size === 0 && typeof window !== "undefined") {
      window.removeEventListener("storage", onStorageEvent);
    }
  };
}

const getReplyDraftsVersion = () => draftVersion;

const isString = (value: unknown): value is string => typeof value === "string";

function mentionOf(value: unknown): Mention | null {
  if (typeof value !== "object" || value === null) return null;
  const { userId, name } = value as Record<string, unknown>;
  return isString(userId) && isString(name) ? { userId, name } : null;
}

function parse(raw: string): SavedReply | null {
  const value: unknown = JSON.parse(raw);
  if (typeof value !== "object" || value === null) return null;
  const { text, replyTo } = value as Record<string, unknown>;
  if (!isString(text)) return null;
  const target =
    typeof replyTo === "object" && replyTo !== null ? (replyTo as Record<string, unknown>) : null;
  return {
    text,
    replyTo:
      target && isString(target.messageId) && isString(target.quote)
        ? {
            messageId: target.messageId,
            quote: target.quote,
            inThread: typeof target.inThread === "boolean" ? target.inThread : null,
            canSwitch: target.canSwitch === true,
            mention: mentionOf(target.mention),
          }
        : null,
  };
}

export function loadReply(key: string): SavedReply | null {
  try {
    const raw = localStorage.getItem(key);
    return raw === null ? null : parse(raw);
  } catch {
    return null;
  }
}

/** An empty reply removes the entry. */
export function saveReply(key: string, reply: SavedReply): void {
  try {
    const previous = localStorage.getItem(key);
    if (reply.text.trim().length === 0) {
      if (previous === null) return;
      localStorage.removeItem(key);
      notifyDraftChange();
      return;
    }
    const serialized = JSON.stringify(reply);
    if (previous === serialized) return;
    localStorage.setItem(key, serialized);
    notifyDraftChange();
  } catch {
    // Storage is a convenience; without it the reply box simply starts empty.
  }
}

/** All non-empty unsent drafts for one channel, keyed by conversation ID as single-line previews. */
export function readChannelDrafts(
  environmentId: string,
  channelId: string,
  _version?: number,
): ReadonlyMap<string, string> {
  const drafts = new Map<string, string>();
  const prefix = channelDraftPrefix(environmentId, channelId);
  try {
    for (let index = 0; index < localStorage.length; index += 1) {
      const key = localStorage.key(index);
      if (key === null || !key.startsWith(prefix)) continue;
      const raw = localStorage.getItem(key);
      if (raw === null) continue;
      try {
        const saved = parse(raw);
        const preview = saved?.text.replace(/\s+/g, " ").trim() ?? "";
        if (preview.length > 0) drafts.set(key.slice(prefix.length), preview);
      } catch {
        // Ignore malformed entries left by older builds.
      }
    }
  } catch {
    // Storage unavailable; show no draft previews.
  }
  return drafts;
}

export function useChannelReplyDrafts(
  environmentId: string,
  channelId: string,
): ReadonlyMap<string, string> {
  const version = useSyncExternalStore(subscribeReplyDrafts, getReplyDraftsVersion);
  return readChannelDrafts(environmentId, channelId, version);
}
