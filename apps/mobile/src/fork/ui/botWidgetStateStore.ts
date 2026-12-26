import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { type ForkUiSavedState, type ForkUiWidgetState } from "@t3tools/fork-client/ui";

import { forkRequest, subscribeToForkEvents } from "../forkApi";
import { createMobileBotWidgetStore } from "./createMobileBotWidgetStore";

const statePath = (widgetId: string) => `/ui/widgets/${encodeURIComponent(widgetId)}/state`;

export function readBotWidgetState(
  environmentId: EnvironmentId,
  widgetId: string,
  signal?: AbortSignal,
) {
  return forkRequest<ForkUiWidgetState>(
    environmentId,
    statePath(widgetId),
    signal ? { signal } : {},
  );
}

export const botWidgetStateStore = createMobileBotWidgetStore(
  {
    getState: (environmentId, widgetId) =>
      readBotWidgetState(EnvironmentId.make(environmentId), widgetId),
    postState: (environmentId, widgetId, body) =>
      forkRequest<ForkUiSavedState>(EnvironmentId.make(environmentId), statePath(widgetId), {
        method: "POST",
        body,
      }),
  },
  subscribeToForkEvents,
);
