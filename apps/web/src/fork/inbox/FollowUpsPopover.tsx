import { ThreadId, type EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { Link } from "@tanstack/react-router";
import { ChevronDownIcon, ListTodoIcon, MessagesSquareIcon } from "lucide-react";
import { useState } from "react";

import { Button } from "../../components/ui/button";
import { Popover, PopoverPopup, PopoverTrigger } from "../../components/ui/popover";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../../components/ui/tooltip";
import { useNowMinute } from "../../hooks/useNowMinute";
import { cn } from "../../lib/utils";
import { BotAvatar } from "../bot/BotAvatar";
import type { InboxDelegation } from "../types";
import { useShownRows } from "../ui/disclosure";
import { CARD, CARD_ROW, PILL } from "../ui/styles";
import {
  FOLLOW_UP_STATE_CLASS,
  FOLLOW_UP_STATE_WORDS,
  followUpActivityAt,
  useFollowUpThreadInfo,
} from "./followUpStatus";
import { agoLabel, followUpMarkerState, minuteToMs, partitionFollowUps } from "./inboxView";

function FollowUpPopoverRow({
  environmentId,
  delegation,
  now,
  onNavigate,
  onSettle,
}: {
  readonly environmentId: EnvironmentId;
  readonly delegation: InboxDelegation;
  readonly now: number;
  readonly onNavigate: (delegation: InboxDelegation) => void;
  readonly onSettle: (delegation: InboxDelegation, settled: boolean) => Promise<void>;
}) {
  const [settling, setSettling] = useState(false);
  const { status, title, deleted } = useFollowUpThreadInfo(environmentId, delegation);
  const state = followUpMarkerState(delegation, status);
  const { handler, thread, settledAt } = delegation;
  const settled = settledAt !== null;
  const name = handler?.name ?? title ?? "Agent";
  const activityAt = followUpActivityAt(delegation);

  const runSettle = async () => {
    if (settling) return;
    setSettling(true);
    await onSettle(delegation, !settled).catch(() => undefined);
    setSettling(false);
  };

  const main = (
    <>
      <span className="flex min-w-0 items-center gap-1.5">
        <span
          className={cn(
            "min-w-0 truncate text-xs",
            settled || deleted
              ? "font-normal text-muted-foreground"
              : "font-medium text-foreground",
          )}
        >
          {name}
        </span>
        {settled && !deleted ? null : (
          <span
            className={cn(
              "shrink-0 text-xs",
              deleted
                ? "font-normal text-muted-foreground"
                : cn("font-medium", FOLLOW_UP_STATE_CLASS[state]),
            )}
          >
            {deleted ? "Deleted" : FOLLOW_UP_STATE_WORDS[state]}
          </span>
        )}
      </span>
      {delegation.preview ? (
        <span className="truncate text-xs text-muted-foreground">{delegation.preview}</span>
      ) : null}
    </>
  );

  const mainClass =
    "flex min-w-0 flex-1 flex-col gap-0.5 rounded-sm text-left outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset";

  return (
    <li className={cn(CARD_ROW, "group/row relative")}>
      {handler ? (
        <BotAvatar name={handler.name} size="sm" />
      ) : (
        <MessagesSquareIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
      )}
      {handler ? (
        <Link
          to="/bots"
          search={{ environmentId, botId: handler.id }}
          className={mainClass}
          onClick={() => onNavigate(delegation)}
        >
          {main}
        </Link>
      ) : thread && !deleted ? (
        <Link
          to="/$environmentId/$threadId"
          params={{ environmentId, threadId: ThreadId.make(thread.threadId) }}
          className={mainClass}
          onClick={() => onNavigate(delegation)}
        >
          {main}
        </Link>
      ) : (
        <div className={mainClass}>{main}</div>
      )}
      <span className="grid shrink-0 grid-cols-1 grid-rows-1 items-center justify-items-end text-xs">
        <span className="col-start-1 row-start-1 text-muted-foreground/70 tabular-nums group-hover/row:invisible group-focus-within/row:invisible pointer-coarse:invisible">
          {agoLabel(activityAt, now)}
        </span>
        <button
          type="button"
          disabled={settling}
          className={cn(
            PILL,
            "col-start-1 row-start-1 -my-0.5 opacity-0 group-hover/row:opacity-100 group-focus-within/row:opacity-100 focus-visible:opacity-100 pointer-coarse:opacity-100",
          )}
          onClick={() => void runSettle()}
        >
          {settled ? "Reopen" : "Settle"}
        </button>
      </span>
    </li>
  );
}

const POPOVER_ROW_LIMIT = 6;

export function FollowUpsPopover({
  environmentId,
  delegations,
  onOpen,
  onSettle,
}: {
  readonly environmentId: EnvironmentId;
  readonly delegations: ReadonlyArray<InboxDelegation>;
  readonly onOpen: (delegation: InboxDelegation) => void;
  readonly onSettle: (delegation: InboxDelegation, settled: boolean) => Promise<void>;
}) {
  const [open, setOpen] = useState(false);
  const [doneToggled, setDoneToggled] = useState<boolean | null>(null);
  const now = minuteToMs(useNowMinute());
  const { open: openItems, done: doneItems } = partitionFollowUps(delegations);
  const visibleOpen = useShownRows(openItems, POPOVER_ROW_LIMIT);
  const visibleDone = useShownRows(doneItems, POPOVER_ROW_LIMIT);
  if (delegations.length === 0) return null;
  const doneExpanded = doneToggled ?? openItems.length === 0;

  const handleNavigate = (delegation: InboxDelegation) => {
    setOpen(false);
    onOpen(delegation);
  };

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) setDoneToggled(null);
      }}
    >
      <Tooltip>
        <TooltipTrigger
          render={
            <PopoverTrigger
              render={
                <Button
                  size={openItems.length > 0 ? "xs" : "icon-xs"}
                  variant="ghost-muted"
                  aria-label="Follow-ups"
                  data-pressed={open ? "" : undefined}
                />
              }
            />
          }
        >
          <ListTodoIcon />
          {openItems.length > 0 ? <span className="tabular-nums">{openItems.length}</span> : null}
        </TooltipTrigger>
        <TooltipPopup side="top">
          {openItems.length > 0 ? `Follow-ups (${openItems.length} open)` : "Follow-ups"}
        </TooltipPopup>
      </Tooltip>
      <PopoverPopup align="end" width="md" padding="compact" aria-label="Follow-ups">
        <div className="flex flex-col gap-3">
          {openItems.length > 0 ? (
            <div className="flex flex-col gap-1.5">
              <p className="px-1.5 text-xs font-medium text-muted-foreground">Open</p>
              <ul className={CARD}>
                {visibleOpen.shown.map((delegation) => (
                  <FollowUpPopoverRow
                    key={delegation.id}
                    environmentId={environmentId}
                    delegation={delegation}
                    now={now}
                    onNavigate={handleNavigate}
                    onSettle={onSettle}
                  />
                ))}
              </ul>
              {visibleOpen.toggle}
            </div>
          ) : null}
          {doneItems.length > 0 ? (
            <div className="flex flex-col gap-1.5">
              <button
                type="button"
                aria-expanded={doneExpanded}
                onClick={() => setDoneToggled(!doneExpanded)}
                className="group/fold flex h-7 min-w-0 cursor-pointer items-center gap-2 rounded-md px-1.5 text-left text-xs font-medium text-muted-foreground outline-none hover:bg-foreground/5 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
              >
                <span className="min-w-0 flex-1 truncate">Done</span>
                <span className="grid shrink-0 grid-cols-1 grid-rows-1 items-center justify-items-end">
                  <span className="col-start-1 row-start-1 font-normal tabular-nums group-hover/fold:invisible group-focus-visible/fold:invisible pointer-coarse:invisible">
                    {doneItems.length}
                  </span>
                  <ChevronDownIcon
                    aria-hidden
                    className={cn(
                      "invisible col-start-1 row-start-1 size-3.5 group-hover/fold:visible group-focus-visible/fold:visible pointer-coarse:visible",
                      !doneExpanded && "-rotate-90",
                    )}
                  />
                </span>
              </button>
              {doneExpanded ? (
                <>
                  <ul className={CARD}>
                    {visibleDone.shown.map((delegation) => (
                      <FollowUpPopoverRow
                        key={delegation.id}
                        environmentId={environmentId}
                        delegation={delegation}
                        now={now}
                        onNavigate={handleNavigate}
                        onSettle={onSettle}
                      />
                    ))}
                  </ul>
                  {visibleDone.toggle}
                </>
              ) : null}
            </div>
          ) : null}
        </div>
      </PopoverPopup>
    </Popover>
  );
}
