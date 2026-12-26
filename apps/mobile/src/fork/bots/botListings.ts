import { useForgeDescriptorSync } from "../forges/useForgeDescriptorSync";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import { filterBotSidebarThreads, type BotSummary } from "@t3tools/fork-client/bots";
import { ForkApiError } from "@t3tools/fork-client/http";
import type { ForkEvent } from "@t3tools/fork-client/sse";
import { useEffect, useSyncExternalStore } from "react";

import { useThreadListNow } from "../../features/threads/use-thread-list-now";
import { useEnvironments } from "../../state/environments";
import { forkRequest, subscribeToForkEvents } from "../forkApi";
import { botSidebarScope } from "./botSidebar";
import { readCachedBotListings, writeCachedBotListings } from "./botListingsCache";

export interface BotListing {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly bots: ReadonlyArray<BotSummary>;
}

const REFRESH_DEBOUNCE_MS = 1_000;
/** A read that failed (still connecting, server restarting) is tried again; no event may follow. */
const RETRY_MS = [2_000, 5_000, 10_000] as const;

const isBotEvent = (event: ForkEvent) => event.type === "bots" || event.type === "reconnect";

/**
 * Each environment's `/bots`, read once however many views show it and cached on disk so the
 * Bots group and work-thread filter apply on cold launch before the network returns. An
 * environment whose server has no bots route (404) or no bots drops out; a blip keeps what was
 * last read.
 */
let hydrated = false;
let listings: ReadonlyMap<EnvironmentId, BotListing> = new Map();
const changeListeners = new Set<() => void>();
const watchers = new Map<EnvironmentId, { count: number; label: string; stop: () => void }>();

function hydrate() {
  if (hydrated) return;
  hydrated = true;
  const cached = readCachedBotListings();
  if (cached.size === 0) return;
  const next = new Map<EnvironmentId, BotListing>();
  for (const [environmentId, bots] of cached) {
    next.set(environmentId, { environmentId, label: "", bots });
  }
  listings = next;
}

function persistListings() {
  writeCachedBotListings(
    new Map(Array.from(listings, ([environmentId, listing]) => [environmentId, listing.bots])),
  );
}

function setListing(environmentId: EnvironmentId, listing: BotListing | null) {
  hydrate();
  const previous = listings.get(environmentId);
  if (listing === null) {
    if (previous === undefined) return;
    const next = new Map(listings);
    next.delete(environmentId);
    listings = next;
    for (const listener of changeListeners) listener();
    persistListings();
    return;
  }
  const sameBots =
    previous !== undefined && JSON.stringify(previous.bots) === JSON.stringify(listing.bots);
  if (sameBots && previous.label === listing.label) return;
  const next = new Map(listings);
  next.set(environmentId, listing);
  listings = next;
  for (const listener of changeListeners) listener();
  if (!sameBots) persistListings();
}

function startWatching(environmentId: EnvironmentId): () => void {
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let running: { again: boolean } | null = null;
  let failures = 0;
  const schedule = (delay: number) => {
    if (timer !== null) return;
    timer = setTimeout(() => {
      timer = null;
      load();
    }, delay);
  };
  const load = () => {
    if (running) {
      running.again = true;
      return;
    }
    const run = { again: false };
    running = run;
    forkRequest<{ bots: ReadonlyArray<BotSummary> }>(environmentId, "/bots")
      .then(
        (body) => {
          if (stopped) return;
          failures = 0;
          const label = watchers.get(environmentId)?.label ?? "";
          setListing(
            environmentId,
            body.bots.length === 0 ? null : { environmentId, label, bots: body.bots },
          );
        },
        (error: unknown) => {
          if (stopped) return;
          if (!(error instanceof ForkApiError) || error.status === 0 || error.status >= 500) {
            schedule(RETRY_MS[failures] ?? 30_000);
            failures += 1;
          } else if (error.status === 404) {
            setListing(environmentId, null);
          }
        },
      )
      .finally(() => {
        running = null;
        if (run.again && !stopped) load();
      });
  };
  load();
  const unsubscribe = subscribeToForkEvents(environmentId, (event) => {
    if (isBotEvent(event)) schedule(REFRESH_DEBOUNCE_MS);
  });
  return () => {
    stopped = true;
    unsubscribe();
    if (timer !== null) clearTimeout(timer);
  };
}

function watch(environmentId: EnvironmentId, label: string): () => void {
  const current = watchers.get(environmentId);
  if (current) {
    current.count += 1;
    current.label = label;
  } else {
    watchers.set(environmentId, { count: 1, label, stop: startWatching(environmentId) });
  }
  return () => {
    const watcher = watchers.get(environmentId);
    if (!watcher) return;
    watcher.count -= 1;
    if (watcher.count === 0) {
      watcher.stop();
      watchers.delete(environmentId);
    }
  };
}

const subscribe = (listener: () => void) => {
  changeListeners.add(listener);
  return () => changeListeners.delete(listener);
};
const getListings = () => {
  hydrate();
  return listings;
};

export function useListedBotName(environmentId: EnvironmentId, botId: string) {
  return useListedBot(environmentId, botId)?.name;
}

export function useListedBot(environmentId: EnvironmentId, botId: string) {
  return useSyncExternalStore(subscribe, () =>
    getListings()
      .get(environmentId)
      ?.bots.find((bot) => bot.id === botId),
  );
}

/** Each connected environment's bots, in the order of the environment list. */
export function useBotListings(): ReadonlyArray<BotListing> {
  useForgeDescriptorSync();
  const { environments } = useEnvironments();
  const connected = environments
    .filter((environment) => environment.connection.phase === "connected")
    .map((environment) => [environment.environmentId, environment.label] as const);
  const connectedKey = JSON.stringify(connected);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reads each connected environment's bots and follows its server events
  useEffect(() => {
    const targets = JSON.parse(connectedKey) as ReadonlyArray<readonly [EnvironmentId, string]>;
    const stops = targets.map(([environmentId, label]) => watch(environmentId, label));
    return () => {
      for (const stop of stops) stop();
    };
  }, [connectedKey]);

  const current = useSyncExternalStore(subscribe, getListings);
  // A reconnecting environment keeps its last read, so its rows do not flash out and back.
  return environments.flatMap((environment) => {
    const listing = current.get(environment.environmentId);
    return listing ? [{ ...listing, label: environment.label }] : [];
  });
}

export function useVisibleBotListings(
  searching: boolean,
  environmentId: EnvironmentId | null,
  projectScope: {
    readonly projectRefs: ReadonlyArray<{
      readonly environmentId: EnvironmentId;
      readonly projectId: ProjectId;
    }>;
  } | null,
) {
  return botSidebarScope(useBotListings(), searching, environmentId, projectScope?.projectRefs);
}

export function useWithoutBotWorkThreads<Thread extends ThreadLike>(
  threads: ReadonlyArray<Thread>,
  isSearching = false,
): ReadonlyArray<Thread> {
  const listings = useBotListings();
  const now = useThreadListNow(threads);
  return filterBotSidebarThreads(threads, listings, {
    isSearching,
    nowMs: Date.parse(now),
  });
}

interface ThreadLike {
  readonly environmentId: EnvironmentId;
  readonly id: string;
  readonly worktreePath?: string | null | undefined;
  readonly pinnedAt?: string | null;
  readonly group?: unknown;
  readonly snoozedUntil?: string | null;
}
