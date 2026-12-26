import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { isForkUiEvent, type ForkEvent } from "@t3tools/fork-client/sse";
import { createUiWidgetStateStore, type UiWidgetStateTransport } from "@t3tools/fork-client/ui";

export function createMobileBotWidgetStore(
  transport: UiWidgetStateTransport,
  subscribe: (environmentId: EnvironmentId, listener: (event: ForkEvent) => void) => () => void,
) {
  const store = createUiWidgetStateStore(transport);
  const environments = new Map<EnvironmentId, ReturnType<typeof followEnvironment>>();

  function followEnvironment(environmentId: EnvironmentId) {
    const detached = new Set<string>();
    let mountCount = 0;
    const releaseIfIdle = () => {
      for (const widgetId of detached) {
        if (!store.getSnapshot(environmentId, widgetId)?.hasPendingWrite) detached.delete(widgetId);
      }
      if (mountCount === 0 && detached.size === 0 && environments.get(environmentId) === binding) {
        environments.delete(environmentId);
        unsubscribe();
      }
    };
    const unsubscribe = subscribe(environmentId, async (event) => {
      if (event.type === "reconnect") {
        await store.handleReconnect(environmentId);
        releaseIfIdle();
      } else if (isForkUiEvent(event)) {
        void store.handleSseEvent(environmentId, event);
      }
    });
    const binding = {
      releaseIfIdle,
      mount(widgetId: string, guest: Parameters<typeof store.mount>[2]) {
        mountCount += 1;
        const unmount = store.mount(environmentId, widgetId, guest);
        return () => {
          unmount();
          mountCount -= 1;
          detached.add(widgetId);
          return store.flush(environmentId, widgetId).finally(releaseIfIdle);
        };
      },
    };
    return binding;
  }

  return {
    ...store,
    flush(environmentId: EnvironmentId, widgetId: string) {
      const environment = environments.get(environmentId);
      return store.flush(environmentId, widgetId).finally(() => environment?.releaseIfIdle());
    },
    mount(
      environmentId: EnvironmentId,
      widgetId: string,
      guest: Parameters<typeof store.mount>[2],
    ) {
      const environment = environments.get(environmentId) ?? followEnvironment(environmentId);
      environments.set(environmentId, environment);
      return environment.mount(widgetId, guest);
    },
  };
}
