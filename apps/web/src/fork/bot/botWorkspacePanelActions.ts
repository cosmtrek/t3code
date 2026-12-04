import type { LinkedThreadTarget } from "@t3tools/client-runtime/linked-thread";
import type { ScopedThreadRef } from "@t3tools/contracts";
import type { useNavigate } from "@tanstack/react-router";

import { linkedThreadRouteParams } from "../../linkedThreadSurface";

export type BotThreadTarget = ScopedThreadRef | LinkedThreadTarget;

export function openFullBotThread(
  navigate: ReturnType<typeof useNavigate>,
  target: BotThreadTarget,
) {
  return "viaEnvironmentId" in target
    ? navigate({
        to: "/linked/$viaEnvironmentId/$linkedEnvironmentId/$linkedThreadId",
        params: linkedThreadRouteParams(target),
      })
    : navigate({
        to: "/$environmentId/$threadId",
        params: { environmentId: target.environmentId, threadId: target.threadId },
      });
}

export function shouldOpenBotWorkspace(panelOpen: boolean, profileSelected: boolean): boolean {
  return !(panelOpen && profileSelected);
}
