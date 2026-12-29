import { useNavigate } from "@tanstack/react-router";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  formatThreadOriginLabel,
  mayHaveForkThreadOrigin,
  type ThreadOriginResponse,
} from "@t3tools/fork-client/thread-origin";

import { useForkResource } from "./useForkResource";

export function useForkThreadOrigin(
  environmentId: EnvironmentId,
  threadId: ThreadId | null,
  enabled: boolean,
  currentThreadTitle?: string | null,
) {
  const navigate = useNavigate();
  const eligibleId =
    enabled && threadId !== null && mayHaveForkThreadOrigin(threadId) ? threadId : null;
  const { data } = useForkResource<ThreadOriginResponse>(
    environmentId,
    eligibleId === null ? null : `/thread-origin?${new URLSearchParams({ threadId: eligibleId })}`,
    () => false,
  );
  const origin = data?.origin ?? null;
  if (origin === null) return null;
  const title = formatThreadOriginLabel(origin, currentThreadTitle);
  return {
    kind: "launched" as const,
    title,
    description: `Open ${title}`,
    open: () => {
      if (origin.kind === "bot") {
        void navigate({ to: "/bots", search: { environmentId, botId: origin.botId } });
      } else {
        void navigate({
          to: "/inbox",
          search: {
            environmentId,
            channelId: origin.channelId,
            conversationId: origin.conversationId,
            ...(origin.messageId ? { messageId: origin.messageId } : {}),
          },
        });
      }
    },
  };
}
