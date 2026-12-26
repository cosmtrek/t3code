import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { BotSummary } from "@t3tools/fork-client/bots";
import { ForkApiError } from "@t3tools/fork-client/http";
import { useEffect, useSyncExternalStore } from "react";

import { useEnvironments } from "../../state/environments";
import { forkRequest } from "../forkApiAccess";
import { subscribeToForkEvents } from "../useForkResource";

interface Listing {
  readonly data: { readonly bots: ReadonlyArray<BotSummary> } | null;
  readonly error: ForkApiError | null;
  readonly loading: boolean;
}

const initial: Listing = { data: null, error: null, loading: true };
const retryDelays = [2_000, 5_000, 10_000];
const watchers = new Map<
  EnvironmentId,
  { count: number; stop: () => void; refresh: () => Promise<void> }
>();
const listeners = new Set<() => void>();
let listings: ReadonlyMap<EnvironmentId, Listing> = new Map();

function record(environmentId: EnvironmentId, listing: Listing) {
  listings = new Map(listings).set(environmentId, listing);
  for (const listener of listeners) listener();
}

function startWatching(environmentId: EnvironmentId) {
  const controller = new AbortController();
  let running: Promise<void> | undefined;
  let queued: Promise<void> | undefined;
  let failures = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let retry: ReturnType<typeof setTimeout> | undefined;

  const read = async () => {
    if (controller.signal.aborted) return;
    clearTimeout(retry);
    const previous = listings.get(environmentId) ?? initial;
    try {
      const data = await forkRequest<NonNullable<Listing["data"]>>(environmentId, "/bots", {
        signal: controller.signal,
      });
      if (controller.signal.aborted) return;
      failures = 0;
      record(environmentId, { data, error: null, loading: false });
    } catch (cause) {
      if (controller.signal.aborted) return;
      const error =
        cause instanceof ForkApiError
          ? cause
          : new ForkApiError(0, "network", cause instanceof Error ? cause.message : String(cause));
      const transient = error.status === 0 || error.status >= 500 || error.code === "unreachable";
      if (transient && !queued) {
        const delay = retryDelays[failures++];
        retry = setTimeout(() => void load(), delay ?? 30_000);
        if (previous.data === null && delay !== undefined) return;
      }
      record(environmentId, {
        data: error.status === 404 ? null : previous.data,
        error,
        loading: false,
      });
    }
  };

  const load = (): Promise<void> => {
    if (running) {
      return (queued ??= running.then(() => {
        queued = undefined;
        return load();
      }));
    }
    running = read().finally(() => {
      running = undefined;
    });
    return running;
  };

  const bump = () => {
    if (timer !== undefined) return;
    timer = setTimeout(() => {
      timer = undefined;
      void load();
    }, 250);
  };
  const unsubscribe = subscribeToForkEvents(environmentId, (event) => {
    if (event.type === "bots" || event.type === "reconnect") bump();
  });
  const poll = setInterval(() => {
    if (document.visibilityState === "visible") bump();
  }, 60_000);
  void load();
  return {
    refresh: load,
    stop: () => {
      controller.abort();
      unsubscribe();
      clearInterval(poll);
      clearTimeout(timer);
      clearTimeout(retry);
    },
  };
}

function watch(environmentId: EnvironmentId) {
  let watcher = watchers.get(environmentId);
  if (watcher === undefined) {
    watcher = { count: 0, ...startWatching(environmentId) };
    watchers.set(environmentId, watcher);
  }
  const owned = watcher;
  owned.count += 1;
  return () => {
    owned.count -= 1;
    if (owned.count === 0) {
      owned.stop();
      watchers.delete(environmentId);
    }
  };
}

export function refreshBotListing(environmentId: EnvironmentId) {
  return watchers.get(environmentId)?.refresh();
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};
const getListings = () => listings;

export function useBotListing(environmentId: EnvironmentId) {
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- shares the environment's bot listing requests with the sidebar
  useEffect(() => watch(environmentId), [environmentId]);
  return useSyncExternalStore(subscribe, () => listings.get(environmentId) ?? initial);
}

export function useBotListings() {
  const { environments } = useEnvironments();
  const connectedKey = JSON.stringify(
    environments
      .filter((environment) => environment.connection.phase === "connected")
      .map((environment) => environment.environmentId),
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- follows the shared bot listings of connected environments
  useEffect(() => {
    const stops = (JSON.parse(connectedKey) as EnvironmentId[]).map(watch);
    return () => {
      for (const stop of stops) stop();
    };
  }, [connectedKey]);

  const current = useSyncExternalStore(subscribe, getListings);
  return environments.flatMap(({ environmentId, label }) => {
    const listing = current.get(environmentId)?.data;
    return listing ? [{ environmentId, label, bots: listing.bots }] : [];
  });
}
