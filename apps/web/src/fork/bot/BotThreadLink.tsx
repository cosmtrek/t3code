import type { SideThreadOpenIntent } from "@t3tools/client-runtime/side-thread";
import type { LinkedThreadTarget } from "@t3tools/client-runtime/linked-thread";
import type { ComponentProps } from "react";

import { ThreadContextChip } from "../../components/ThreadContextChip";
import { cn } from "../../lib/utils";
import { SIDEBAR_STATUS, useInboxThreadStatus } from "../inbox/DelegationPane";
import { useSideThreadTrigger } from "../../hooks/useSideThreadTrigger";

import type { BotThreadTarget } from "./botWorkspacePanelActions";

export type OpenBotThread = (ref: BotThreadTarget, intent: SideThreadOpenIntent) => void;

export function BotThreadLink({
  onOpen,
  linked,
  ...props
}: ComponentProps<typeof ThreadContextChip> & {
  readonly onOpen: OpenBotThread;
  readonly linked?: LinkedThreadTarget | undefined;
}) {
  const trigger = useSideThreadTrigger();
  const status = useInboxThreadStatus(props.record);
  const presentation = status === null || status === "ready" ? null : SIDEBAR_STATUS[status];
  return (
    <ThreadContextChip
      {...props}
      status={
        status === null ? null : (
          <span
            aria-hidden
            className={cn(
              "ms-0.5 size-1.5 shrink-0 rounded-full bg-current",
              presentation?.className ?? "text-muted-foreground",
            )}
          />
        )
      }
      trigger={
        <button
          type="button"
          aria-description={status === null ? undefined : (presentation?.label ?? "Ready")}
          {...trigger((intent) => onOpen(linked ?? props.record, intent))}
        />
      }
    />
  );
}
