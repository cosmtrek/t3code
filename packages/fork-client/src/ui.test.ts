import { describe, expect, it, vi } from "vite-plus/test";
import {
  createUiWidgetStateStore,
  parseT3UiGuestMessage,
  isSafeSandboxV2ImageUrl,
  type ForkUiWidgetState,
} from "./ui.ts";
import { invalidatesBot, invalidatesWidget } from "./sse.ts";

const snapshot = (revision: number, state: unknown): ForkUiWidgetState => ({
  widgetId: "w",
  attachmentId: "a",
  scopeKind: "bot",
  scopeId: "b",
  sandboxVersion: 2,
  revision,
  hasState: true,
  state,
  updatedAt: "now",
});

describe("widget state coordinator", () => {
  it("fans out immediately, serializes posts, and acknowledges the origin", async () => {
    const postState = vi.fn(async (_environment, _widget, body) =>
      snapshot(body.baseRevision + 1, body.state),
    );
    const store = createUiWidgetStateStore({ getState: async () => snapshot(0, null), postState });
    const first = vi.fn();
    const second = vi.fn();
    store.mount("e", "w", { hostInstanceId: "1", postSync: first });
    store.mount("e", "w", { hostInstanceId: "2", postSync: second });
    store.handleGuestStateChange("e", "w", "1", { x: 1 });
    expect(second).toHaveBeenLastCalledWith(
      expect.objectContaining({ params: expect.objectContaining({ state: { x: 1 } }) }),
    );
    expect(first).not.toHaveBeenCalled();
    const firstFlush = store.flush("e", "w");
    expect(store.flush("e", "w")).toBe(firstFlush);
    await firstFlush;
    expect(postState).toHaveBeenCalledTimes(1);
    expect(first).toHaveBeenLastCalledWith(
      expect.objectContaining({ params: expect.objectContaining({ revision: 1, ackOnly: true }) }),
    );
    store.clearEnvironment("e");
    expect(store.getSnapshot("e", "w")).toBeUndefined();
  });

  it("locks the editing guest revision while the initial GET returns a newer snapshot", async () => {
    const reading = Promise.withResolvers<ForkUiWidgetState>();
    const remote = snapshot(5, "other device");
    const getState = vi.fn().mockReturnValueOnce(reading.promise).mockResolvedValue(remote);
    const postState = vi.fn().mockRejectedValue({ status: 409 });
    const store = createUiWidgetStateStore({ getState, postState });
    const first = vi.fn();
    const second = vi.fn();
    store.mount("e", "w", { hostInstanceId: "1", postSync: first });
    store.mount("e", "w", { hostInstanceId: "2", postSync: second });
    store.handleGuestReady("e", "w", "1", 4);
    store.handleGuestReady("e", "w", "2", 4);
    store.handleGuestStateChange("e", "w", "1", "local");
    const saving = store.flush("e", "w");
    reading.resolve(remote);
    await saving;
    expect(getState).toHaveBeenCalledTimes(2);
    expect(postState).toHaveBeenCalledExactlyOnceWith("e", "w", {
      baseRevision: 4,
      state: "local",
    });
    expect(store.getSnapshot("e", "w")).toMatchObject({
      confirmedRevision: 5,
      confirmedState: "other device",
      hasPendingWrite: false,
    });
    expect(second.mock.calls.map(([message]) => message.params.state)).toEqual([
      "local",
      "other device",
    ]);
    store.clearEnvironment("e");
  });

  it("uses a newer remounted guest revision for its first write", async () => {
    let remote = snapshot(4, "initial");
    const getState = vi.fn(async () => remote);
    const postState = vi.fn(async (_environment, _widget, body) => {
      if (body.baseRevision !== remote.revision)
        throw Object.assign(new Error("conflict"), { status: 409 });
      remote = snapshot(remote.revision + 1, body.state);
      return remote;
    });
    const store = createUiWidgetStateStore({ getState, postState });
    const unmount = store.mount("e", "w", { hostInstanceId: "1", postSync: vi.fn() });
    await store.handleReconnect("e");
    unmount();
    remote = snapshot(5, "other device");
    store.mount("e", "w", { hostInstanceId: "2", postSync: vi.fn() });
    store.handleGuestReady("e", "w", "2", 5);
    store.handleGuestStateChange("e", "w", "2", "edited");
    await store.flush("e", "w");
    expect(postState).toHaveBeenCalledExactlyOnceWith("e", "w", {
      baseRevision: 5,
      state: "edited",
    });
    expect(getState).toHaveBeenCalledTimes(2);
    expect(remote).toMatchObject({ revision: 6, state: "edited" });
    store.clearEnvironment("e");
  });

  it("uses the remounted guest revision when replacing a failed offline edit", async () => {
    let remote = snapshot(4, "initial");
    const postState = vi
      .fn(async (_environment, _widget, body) => {
        if (body.baseRevision !== remote.revision)
          throw Object.assign(new Error("conflict"), { status: 409 });
        remote = snapshot(remote.revision + 1, body.state);
        return remote;
      })
      .mockRejectedValueOnce(new Error("offline"));
    const store = createUiWidgetStateStore({ getState: async () => remote, postState });
    const unmount = store.mount("e", "w", { hostInstanceId: "1", postSync: vi.fn() });
    store.handleGuestReady("e", "w", "1", 4);
    store.handleGuestStateChange("e", "w", "1", "offline edit");
    unmount();
    await store.flush("e", "w");
    expect(store.hasPendingWork("e")).toBe(true);
    expect(store.hasPendingWork("other")).toBe(false);
    remote = snapshot(5, "other device");
    store.mount("e", "w", { hostInstanceId: "2", postSync: vi.fn() });
    store.handleGuestReady("e", "w", "2", 5);
    store.handleGuestStateChange("e", "w", "2", "remount edit");
    await store.flush("e", "w");
    expect(postState.mock.calls).toEqual([
      ["e", "w", { baseRevision: 4, state: "offline edit" }],
      ["e", "w", { baseRevision: 5, state: "remount edit" }],
    ]);
    expect(remote).toMatchObject({ revision: 6, state: "remount edit" });
    expect(store.hasPendingWork("e")).toBe(false);
    store.clearEnvironment("e");
  });

  it("follows a higher revision reported by another ready guest during calibration", async () => {
    const reading = Promise.withResolvers<ForkUiWidgetState>();
    const getState = vi
      .fn()
      .mockReturnValueOnce(reading.promise)
      .mockResolvedValue(snapshot(6, "current"));
    const store = createUiWidgetStateStore({ getState, postState: vi.fn() });
    const firstSync = vi.fn();
    const secondSync = vi.fn();
    store.mount("e", "w", { hostInstanceId: "1", postSync: firstSync });
    store.mount("e", "w", { hostInstanceId: "2", postSync: secondSync });
    store.handleGuestReady("e", "w", "1", 5);
    await Promise.resolve();
    expect(getState).toHaveBeenCalledTimes(1);
    store.handleGuestReady("e", "w", "2", 6);
    const calibrated = store.handleReconnect("e");
    reading.resolve(snapshot(5, "older"));
    await calibrated;
    expect(getState).toHaveBeenCalledTimes(2);
    expect(firstSync.mock.calls.map(([message]) => message.params.revision)).toEqual([5, 6]);
    expect(secondSync.mock.calls.map(([message]) => message.params.revision)).toEqual([6]);
    store.clearEnvironment("e");
  });

  it("adopts server state after a second conflict even while the guest keeps editing", async () => {
    const first = Promise.withResolvers<ForkUiWidgetState>();
    const second = Promise.withResolvers<ForkUiWidgetState>();
    const firstSent = Promise.withResolvers<void>();
    const secondSent = Promise.withResolvers<void>();
    const getState = vi
      .fn()
      .mockResolvedValueOnce(snapshot(5, "remote first"))
      .mockResolvedValueOnce(snapshot(6, "remote latest"));
    const postState = vi
      .fn()
      .mockImplementationOnce(() => {
        firstSent.resolve();
        return first.promise;
      })
      .mockImplementationOnce(() => {
        secondSent.resolve();
        return second.promise;
      });
    const store = createUiWidgetStateStore({ getState, postState });
    const postSync = vi.fn();
    store.mount("e", "w", { hostInstanceId: "1", postSync });
    store.handleGuestStateChange("e", "w", "1", "first");
    const saving = store.flush("e", "w");
    await firstSent.promise;
    store.handleGuestStateChange("e", "w", "1", "during first");
    first.reject({ status: 409 });
    await secondSent.promise;
    store.handleGuestStateChange("e", "w", "1", "during retry");
    const exhausted = { status: 409 };
    second.reject(exhausted);
    await saving;
    expect(postState.mock.calls).toEqual([
      ["e", "w", { baseRevision: 0, state: "first" }],
      ["e", "w", { baseRevision: 5, state: "during first" }],
    ]);
    expect(store.getSnapshot("e", "w")).toMatchObject({
      confirmedRevision: 6,
      confirmedState: "remote latest",
      hasPendingWrite: false,
      lastError: exhausted,
    });
    expect(postSync).toHaveBeenLastCalledWith(
      expect.objectContaining({
        params: expect.objectContaining({ revision: 6, state: "remote latest" }),
      }),
    );
    expect(store.hasPendingWork("e")).toBe(false);
    store.clearEnvironment("e");
  });

  it("follows a newer SSE revision received during a deduplicated GET", async () => {
    const reading = Promise.withResolvers<ForkUiWidgetState>();
    const getState = vi
      .fn()
      .mockReturnValueOnce(reading.promise)
      .mockResolvedValue(snapshot(6, "newer"));
    const store = createUiWidgetStateStore({ getState, postState: vi.fn() });
    const postSync = vi.fn();
    store.mount("e", "w", { hostInstanceId: "1", postSync });
    const event = {
      type: "ui-state",
      widgetId: "w",
      scopeKind: "bot",
      scopeId: "b",
      updatedAt: "now",
    } as const;
    const first = store.handleSseEvent("e", { ...event, revision: 5 });
    await Promise.resolve();
    expect(getState).toHaveBeenCalledTimes(1);
    expect(store.handleSseEvent("e", { ...event, revision: 6 })).toBe(first);
    reading.resolve(snapshot(5, "older"));
    await first;
    expect(getState).toHaveBeenCalledTimes(2);
    expect(postSync.mock.calls.map(([message]) => message.params.revision)).toEqual([5, 6]);
    store.clearEnvironment("e");
  });

  it("retries pending writes on reconnect even after the editor unmounts", async () => {
    const postState = vi
      .fn()
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValue(snapshot(1, "local"));
    const store = createUiWidgetStateStore({ getState: vi.fn(), postState });
    const unmount = store.mount("e", "w", { hostInstanceId: "1", postSync: vi.fn() });
    store.handleGuestStateChange("e", "w", "1", "local");
    unmount();
    await store.flush("e", "w");
    expect(store.getSnapshot("e", "w")?.hasPendingWrite).toBe(true);
    await store.handleReconnect("e");
    expect(postState.mock.calls).toEqual([
      ["e", "w", { baseRevision: 0, state: "local" }],
      ["e", "w", { baseRevision: 0, state: "local" }],
    ]);
    expect(store.getSnapshot("e", "w")?.hasPendingWrite).toBe(false);
    store.clearEnvironment("e");
  });

  it("isolates a throwing sibling while delivering and scheduling the write", async () => {
    vi.useFakeTimers();
    try {
      const postState = vi.fn().mockResolvedValue(snapshot(1, "local"));
      const store = createUiWidgetStateStore({ getState: vi.fn(), postState });
      const postSync = vi.fn();
      store.mount("e", "w", { hostInstanceId: "1", postSync: vi.fn() });
      store.mount("e", "w", {
        hostInstanceId: "2",
        postSync: () => {
          throw new Error("closed frame");
        },
      });
      store.mount("e", "w", { hostInstanceId: "3", postSync });
      store.handleGuestStateChange("e", "w", "1", "local");
      expect(postSync).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(300);
      expect(postState).toHaveBeenCalledTimes(1);
      expect(store.getSnapshot("e", "w")?.hasPendingWrite).toBe(false);
      store.clearEnvironment("e");
    } finally {
      vi.useRealTimers();
    }
  });

  it("retries a newer local edit once after a conflict calibration", async () => {
    const sent: number[] = [];
    let failFirst: (error: unknown) => void = () => {};
    const first = Promise.withResolvers<void>();
    const store = createUiWidgetStateStore({
      getState: async () => snapshot(8, "server"),
      postState: (_environment, _widget, body) => {
        sent.push(body.baseRevision);
        if (sent.length === 1) {
          first.resolve();
          return new Promise((_resolve, reject) => {
            failFirst = reject;
          });
        }
        return Promise.resolve(snapshot(body.baseRevision + 1, body.state));
      },
    });
    store.mount("e", "w", { hostInstanceId: "1", postSync: vi.fn() });
    store.handleGuestStateChange("e", "w", "1", "old");
    const saving = store.flush("e", "w");
    await first.promise;
    store.handleGuestStateChange("e", "w", "1", "new");
    failFirst({ status: 409 });
    await saving;
    expect(sent).toEqual([0, 8]);
    expect(store.getSnapshot("e", "w")).toMatchObject({
      confirmedRevision: 9,
      confirmedState: "new",
      hasPendingWrite: false,
    });
    store.clearEnvironment("e");
  });
});

describe("widget protocol", () => {
  it("accepts null state and rejects oversized changes and external previews", () => {
    const message = (state: unknown) => ({
      jsonrpc: "2.0",
      method: "t3ui/state-change",
      params: { widgetId: "w", clientSeq: 1, state },
    });
    expect(parseT3UiGuestMessage(JSON.stringify(message(null)))).toEqual(message(null));
    expect(parseT3UiGuestMessage(message("你".repeat(22_000)))).toBeUndefined();
    expect(isSafeSandboxV2ImageUrl("data:image/png;base64,aaaa")).toBe(true);
    expect(isSafeSandboxV2ImageUrl("https://example.test/image.png")).toBe(false);
    const event = {
      type: "ui-state",
      widgetId: "w",
      scopeKind: "bot",
      scopeId: "b",
      revision: 1,
      updatedAt: "now",
    };
    expect(invalidatesWidget(event, "w")).toBe(true);
    expect(invalidatesBot(event, "b", "chat")).toBe(false);
  });
});
