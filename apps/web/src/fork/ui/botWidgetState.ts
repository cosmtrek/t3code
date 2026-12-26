import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { isForkUiEvent } from "@t3tools/fork-client/sse";
import {
  createUiWidgetStateStore,
  T3UI_READY_METHOD,
  T3UI_STATE_CHANGE_METHOD,
  type T3UiGuestMessage,
  type UiWidgetStateTransport,
} from "@t3tools/fork-client/ui";

import { forkRequest } from "../forkApiAccess";
import { subscribeToForkEvents } from "../useForkResource";

export const widgetPath = (widgetId: string) => `/ui/widgets/${encodeURIComponent(widgetId)}`;

export function createBotWidgetState(
  transport: UiWidgetStateTransport,
  subscribe: typeof subscribeToForkEvents,
) {
  const store = createUiWidgetStateStore(transport);
  const subscriptions = new Map<EnvironmentId, { count: number; stop: () => void }>();

  return {
    ...store,
    handleGuestMessage(
      environmentId: EnvironmentId,
      instanceId: string,
      message: T3UiGuestMessage,
    ) {
      const { widgetId } = message.params;
      if (message.method === T3UI_READY_METHOD) {
        store.handleGuestReady(environmentId, widgetId, instanceId, message.params.revision);
        return true;
      }
      if (message.method === T3UI_STATE_CHANGE_METHOD) {
        store.handleGuestStateChange(environmentId, widgetId, instanceId, message.params.state);
        return true;
      }
      return false;
    },
    follow(environmentId: EnvironmentId) {
      let subscription = subscriptions.get(environmentId);
      if (!subscription) {
        subscription = {
          count: 0,
          stop: subscribe(environmentId, (event) => {
            if (isForkUiEvent(event)) void store.handleSseEvent(environmentId, event);
            if (event.type === "reconnect") void store.handleReconnect(environmentId);
          }),
        };
        subscriptions.set(environmentId, subscription);
      }
      subscription.count++;
      return () => {
        if (--subscription.count > 0) return;
        subscription.stop();
        subscriptions.delete(environmentId);
      };
    },
  };
}

export const botWidgetState = createBotWidgetState(
  {
    getState: (environmentId, widgetId) =>
      forkRequest(environmentId as EnvironmentId, `${widgetPath(widgetId)}/state`),
    postState: (environmentId, widgetId, body) =>
      forkRequest(environmentId as EnvironmentId, `${widgetPath(widgetId)}/state`, {
        method: "POST",
        body,
      }),
  },
  subscribeToForkEvents,
);

export function flushWidgetState() {
  void botWidgetState.flushAll().catch(() => undefined);
}
