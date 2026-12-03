import type { EnvironmentId } from "@t3tools/contracts";
import { BotIcon } from "lucide-react";

import { cn } from "../../lib/utils";
import type { InboxDelegation } from "../types";
import { FOLLOW_UP_STATE_WORDS, useFollowUpThreadStatus } from "./DelegationPane";
import { followUpMarkerState } from "./inboxView";

export function FollowUpMarker({
  environmentId,
  delegation,
  onSelect,
}: {
  readonly environmentId: EnvironmentId;
  readonly delegation: InboxDelegation;
  readonly onSelect: (delegation: InboxDelegation) => void;
}) {
  const status = useFollowUpThreadStatus(environmentId, delegation);
  const state = followUpMarkerState(delegation, status);
  const draft = delegation.settledAt === null && delegation.hasDraft;
  const label = draft ? "Draft" : FOLLOW_UP_STATE_WORDS[state];
  return (
    <button
      type="button"
      aria-label={`${delegation.handler?.name ?? "Delegation"}: ${label}`}
      className={cn(
        "inline-flex h-6 max-w-full cursor-pointer items-center gap-1.5 rounded-md bg-foreground/5 px-1.5 text-xs outline-none hover:bg-foreground/8 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
        draft ? "font-medium text-success" : "text-muted-foreground hover:text-foreground",
      )}
      onClick={() => onSelect(delegation)}
    >
      <BotIcon aria-hidden className="size-3.5 shrink-0" />
      {label}
    </button>
  );
}
