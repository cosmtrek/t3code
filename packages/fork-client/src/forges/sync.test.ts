import { expect, it, vi } from "vite-plus/test";
import { ForkApiError } from "../http.ts";
import type { ForkEvent } from "../sse.ts";
import { makeForgeDescriptorSync } from "./sync.ts";

it("coalesces refreshes, silently clears older servers, and discards stopped requests", async () => {
  const first = Promise.withResolvers<unknown>();
  const second = Promise.withResolvers<unknown>();
  const last = Promise.withResolvers<unknown>();
  const reread = Promise.withResolvers<void>();
  const cleared = Promise.withResolvers<void>();
  const read = vi
    .fn<(_id: string, _signal: AbortSignal) => Promise<unknown>>()
    .mockReturnValueOnce(first.promise)
    .mockImplementationOnce(() => {
      reread.resolve();
      return second.promise;
    })
    .mockReturnValueOnce(last.promise);
  let notify: (event: ForkEvent) => void = () => undefined;
  const unsubscribe = vi.fn();
  const update = vi.fn();
  const clear = vi.fn(() => cleared.resolve());
  const watch = makeForgeDescriptorSync({
    read,
    update,
    clear,
    subscribe: (_id, listener) => {
      notify = listener;
      return unsubscribe;
    },
  });
  const stop = watch("example");
  const releaseSecondMount = watch("example");
  expect(read).toHaveBeenCalledTimes(1);
  notify({ type: "inbox" });
  notify({ type: "forges" });
  notify({ type: "reconnect" });
  first.resolve([]);
  await reread.promise;
  expect(read).toHaveBeenCalledTimes(2);
  expect(update).not.toHaveBeenCalled();
  second.reject(new ForkApiError(404, "not_found", "Unavailable on this server"));
  await cleared.promise;
  expect(clear).toHaveBeenCalledWith("example");
  releaseSecondMount();
  expect(unsubscribe).not.toHaveBeenCalled();
  notify({ type: "forges" });
  stop();
  last.resolve([]);
  await last.promise;
  expect(read.mock.calls[2]?.[1].aborted).toBe(true);
  expect(update).not.toHaveBeenCalled();
  expect(unsubscribe).toHaveBeenCalledOnce();
});

it("retries a transient initial failure and cancels backoff when disconnected", async () => {
  vi.useFakeTimers();
  try {
    const unavailable = new ForkApiError(503, "unavailable", "Unavailable");
    const read = vi
      .fn<(_id: string, _signal: AbortSignal) => Promise<unknown>>()
      .mockRejectedValueOnce(unavailable)
      .mockResolvedValueOnce([])
      .mockRejectedValueOnce(unavailable);
    const update = vi.fn();
    const clear = vi.fn();
    const watch = makeForgeDescriptorSync({
      read,
      update,
      clear,
      subscribe: () => () => undefined,
    });
    const stop = watch("recovering");
    await vi.advanceTimersByTimeAsync(1_999);
    expect(read).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(read).toHaveBeenCalledTimes(2);
    expect(update).toHaveBeenCalledExactlyOnceWith("recovering", []);
    stop();

    const disconnect = watch("disconnected");
    await vi.advanceTimersByTimeAsync(0);
    expect(vi.getTimerCount()).toBe(1);
    disconnect();
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(read).toHaveBeenCalledTimes(3);
    expect(clear).toHaveBeenCalledWith("disconnected");
  } finally {
    vi.useRealTimers();
  }
});

it("recovers descriptors when initial GET sees empty before handshake completes and SSE delivers initial forges frame", async () => {
  const readyDescriptor = {
    instanceId: "demo",
    label: "Example Forge",
    webAuthorities: ["forge.example.com"],
    sshAuthorities: ["git.example.com"],
    basePath: "/git",
    defaultCloneTransport: "ssh",
    repositoryPathHint: "group/repo",
    terminology: {
      shortLabel: "MR",
      shortLabelWithArticle: "an MR",
      singular: "merge request",
      plural: "merge requests",
    },
    routes: { changeRequestPaths: ["/{repo}/changes/{number}"] },
    actions: [],
  };
  let serverReady = false;
  let sseListener: (event: ForkEvent) => void = () => undefined;
  const updatedWithDescriptor = Promise.withResolvers<void>();
  const read = vi.fn(async () => (serverReady ? [readyDescriptor] : []));
  const update = vi.fn((_id: string, items: ReadonlyArray<unknown>) => {
    if (items.length > 0) updatedWithDescriptor.resolve();
  });
  const clear = vi.fn();
  const watch = makeForgeDescriptorSync({
    read,
    update,
    clear,
    subscribe: (_id, listener) => {
      sseListener = listener;
      return () => {
        sseListener = () => undefined;
      };
    },
  });

  const stop = watch("env-race");
  try {
    await vi.waitFor(() => expect(update).toHaveBeenCalledWith("env-race", []));
    serverReady = true;
    sseListener({ type: "forges" });
    await updatedWithDescriptor.promise;
    expect(read).toHaveBeenCalledTimes(2);
    expect(update).toHaveBeenCalledWith("env-race", [readyDescriptor]);
  } finally {
    stop();
  }
});
