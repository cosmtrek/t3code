import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { ThreadId, type EnvironmentId } from "@t3tools/contracts";
import { BotIcon, ChevronRightIcon } from "lucide-react";

import { resolveSidebarRowStatus } from "../../components/Sidebar.logic";
import { useThreadShell } from "../../state/entities";
import { BotAvatar } from "../bot/BotAvatar";
import type { InboxDelegation } from "../types";
import { FOLLOW_UP_STATE_WORDS, FollowUpStateWord, NEEDS_YOU_STATUSES } from "./DelegationPane";
import { followUpMarkerState } from "./inboxView";

/**
 * A follow-up's marker under its first message, ahead of the reactions and the same height as
 * them: who handles it and its state. It opens the follow-up's panel.
 */
export function FollowUpMarker({
  environmentId,
  delegation,
  onSelect,
}: {
  readonly environmentId: EnvironmentId;
  readonly delegation: InboxDelegation;
  readonly onSelect: (delegation: InboxDelegation) => void;
}) {
  const live = delegation.thread !== null && delegation.thread.detachedAt === null;
  const shell = useThreadShell(
    live && !delegation.handler
      ? scopeThreadRef(environmentId, ThreadId.make(delegation.thread!.threadId))
      : null,
  );
  const status = shell
    ? resolveSidebarRowStatus(shell)
    : delegation.thread?.status === "running"
      ? "working"
      : null;
  const state = followUpMarkerState(delegation, {
    blocked: status !== null && NEEDS_YOU_STATUSES.has(status),
    working: status === "working" || status === "preparing",
  });
  const bot = delegation.handler?.name ?? null;
  return (
    <button
      type="button"
      aria-label={`${bot ?? "Delegation"} · ${FOLLOW_UP_STATE_WORDS[state]}`}
      className="inline-flex h-6 max-w-full min-w-0 cursor-pointer items-center gap-1.5 rounded-full bg-foreground/5 ps-1.5 pe-1 text-xs transition-colors duration-120 outline-none hover:bg-foreground/8 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
      onClick={() => onSelect(delegation)}
    >
      {bot !== null ? (
        <>
          <BotAvatar name={bot} size="sm" />
          <span className="min-w-0 truncate font-medium text-foreground">{bot}</span>
          <span aria-hidden className="text-muted-foreground/70">
            ·
          </span>
        </>
      ) : (
        <BotIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
      )}
      <FollowUpStateWord state={state} />
      <ChevronRightIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground/70" />
    </button>
  );
}
