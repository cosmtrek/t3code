import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ForkEvent } from "@t3tools/fork-client/sse";
import type { ForkUiWidgetState, T3UiStateSync } from "@t3tools/fork-client/ui";
import { expect, it, vi } from "vite-plus/test";

import { createBotWidgetState } from "./botWidgetState";

it("forwards ready, local changes and SSE updates through the Web state host", async () => {
  const environment = EnvironmentId.make("widget-state-test");
  const widgetId = "build/chart";
  const state: ForkUiWidgetState = {
    widgetId,
    hasState: true,
    state: { tab: "summary" },
    revision: 1,
    attachmentId: "chart",
    scopeKind: "bot",
    scopeId: "build-bot",
    sandboxVersion: 2,
    updatedAt: "2026-12-26T00:00:00Z",
  };
  let server = state;
  const getState = vi.fn(async () => server);
  const postState = vi.fn(async () => ({ ...state, state: { tab: "details" }, revision: 2 }));
  const unsubscribe = vi.fn();
  const subscribe = vi.fn(
    (_id: EnvironmentId, _listener: (event: ForkEvent) => void) => unsubscribe,
  );
  const host = createBotWidgetState({ getState, postState }, subscribe);
  const firstSync = Promise.withResolvers<T3UiStateSync>();
  const externalSync = Promise.withResolvers<T3UiStateSync>();
  const inline = vi.fn((message: T3UiStateSync) => {
    if (message.params.revision === 1) firstSync.resolve(message);
    if (message.params.revision === 3) externalSync.resolve(message);
  });
  const panel = vi.fn();
  const stopInline = host.mount(environment, widgetId, {
    hostInstanceId: "inline",
    postSync: inline,
  });
  const stopPanel = host.mount(environment, widgetId, { hostInstanceId: "panel", postSync: panel });
  const stopInlineEvents = host.follow(environment);
  const stopPanelEvents = host.follow(environment);

  try {
    expect(subscribe).toHaveBeenCalledTimes(1);
    host.handleGuestMessage(environment, "inline", {
      jsonrpc: "2.0",
      method: "t3ui/ready",
      params: { widgetId, revision: 0, hasState: false },
    });
    const first = await firstSync.promise;
    expect(first.params).toEqual({
      widgetId,
      revision: 1,
      hasState: true,
      state: { tab: "summary" },
    });
    expect(panel).toHaveBeenCalledWith(first);

    host.handleGuestMessage(environment, "inline", {
      jsonrpc: "2.0",
      method: "t3ui/state-change",
      params: { widgetId, state: { tab: "details" }, clientSeq: 1 },
    });
    expect(panel).toHaveBeenLastCalledWith({
      jsonrpc: "2.0",
      method: "t3ui/state-sync",
      params: { widgetId, revision: 1, hasState: true, state: { tab: "details" } },
    });
    await host.flush(environment, widgetId);
    expect(postState).toHaveBeenCalledExactlyOnceWith(environment, widgetId, {
      state: { tab: "details" },
      baseRevision: 1,
    });

    stopInlineEvents();
    expect(unsubscribe).not.toHaveBeenCalled();
    server = { ...state, state: { tab: "metrics" }, revision: 3 };
    const onEvent = subscribe.mock.calls[0]![1];
    onEvent({
      type: "ui-state",
      widgetId,
      scopeKind: state.scopeKind,
      scopeId: state.scopeId,
      revision: server.revision,
      updatedAt: state.updatedAt,
    });
    const external = await externalSync.promise;
    expect(external.params).toEqual({
      widgetId,
      revision: 3,
      hasState: true,
      state: { tab: "metrics" },
    });
    expect(panel).toHaveBeenLastCalledWith(external);
    expect(getState).toHaveBeenCalledTimes(2);
  } finally {
    stopInline();
    stopPanel();
    stopPanelEvents();
    host.clearEnvironment(environment);
  }
  expect(unsubscribe).toHaveBeenCalledExactlyOnceWith();
});
