import { LegendList } from "@legendapp/list/react";
import type { EnvironmentId } from "@t3tools/contracts";
import { CopyIcon, EllipsisIcon, Trash2Icon } from "lucide-react";
import { useState } from "react";

import { Button } from "../../components/ui/button";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../../components/ui/menu";
import { useNowMinute } from "../../hooks/useNowMinute";
import { cn } from "../../lib/utils";
import { UnreadCount } from "../presentation";
import type { InboxConversation, InboxDelegation } from "../types";
import {
  agoLabel,
  followUpNeedsYou,
  lastMessageLine,
  minuteToMs,
  nameOrUnknown,
} from "./inboxView";
import { SIDEBAR_STATUS, useFollowUpThreadStatus } from "./DelegationPane";
import { copyConversationId } from "./itemActions";

export interface ConversationHandlers {
  readonly onSelect: (conversation: InboxConversation) => void;
}

const LIST_CLASS = "min-h-0 flex-1 overscroll-contain [scrollbar-gutter:stable]";

/** The open conversation's menu also discards its delegations' drafts. */
export function ConversationMenu({
  conversation,
  drafts = 0,
  onDiscardDrafts,
}: {
  readonly conversation: InboxConversation;
  /** How many of its delegations hold a draft reply. */
  readonly drafts?: number;
  readonly onDiscardDrafts?: (conversation: InboxConversation) => void;
}) {
  return (
    <Menu>
      <MenuTrigger
        render={
          <Button
            size="icon-xs"
            variant="ghost-muted"
            aria-label="Conversation actions"
            onClick={(event) => event.stopPropagation()}
          />
        }
      >
        <EllipsisIcon />
      </MenuTrigger>
      <MenuPopup align="end">
        <MenuItem onClick={() => void copyConversationId(conversation)}>
          <CopyIcon />
          Copy chat ID
        </MenuItem>
        {drafts > 0 && onDiscardDrafts ? (
          <MenuItem onClick={() => onDiscardDrafts(conversation)}>
            <Trash2Icon />
            {drafts === 1 ? "Discard draft" : `Discard ${drafts} drafts`}
          </MenuItem>
        ) : null}
      </MenuPopup>
    </Menu>
  );
}

export function FollowUpStatus({
  environmentId,
  delegation,
}: {
  readonly environmentId: EnvironmentId;
  readonly delegation: InboxDelegation;
}) {
  const status = useFollowUpThreadStatus(environmentId, delegation);
  if (!followUpNeedsYou(delegation, status)) return null;
  if (delegation.hasDraft) {
    return <span className="shrink-0 text-xs font-medium text-success">Draft</span>;
  }
  if (status === null || status === "ready") return null;
  const { label, className } = SIDEBAR_STATUS[status];
  return <span className={cn("shrink-0 text-xs font-medium", className)}>{label}</span>;
}

function ConversationRow({
  environmentId,
  conversation,
  followUp,
  now,
  selected,
  handlers,
}: {
  readonly environmentId: EnvironmentId;
  readonly conversation: InboxConversation;
  readonly followUp: InboxDelegation | undefined;
  readonly now: number;
  readonly selected: boolean;
  readonly handlers: ConversationHandlers;
}) {
  // An unread conversation with an unknown count still has at least one unread message.
  const badge = conversation.unread ? Math.max(conversation.unreadCount ?? 1, 1) : 0;
  return (
    <div className="relative mx-1.5 rounded-lg">
      <div
        className={cn(
          "group/row relative flex min-w-0 items-start rounded-lg transition-colors duration-120",
          selected
            ? "bg-foreground/9 text-foreground"
            : "bg-background pointer-fine:hover:bg-foreground/5",
        )}
      >
        <button
          type="button"
          className="flex min-w-0 flex-1 cursor-pointer flex-col gap-0.5 rounded-lg px-2.5 py-2 text-left"
          aria-current={selected ? "true" : undefined}
          onClick={() => handlers.onSelect(conversation)}
        >
          <span className="flex min-w-0 items-center gap-2">
            <span className="min-w-0 flex-1 truncate text-sm font-medium text-foreground">
              {nameOrUnknown(conversation.name)}
            </span>
            <span className="ms-auto flex shrink-0 items-center gap-1.5">
              {followUp ? (
                <FollowUpStatus environmentId={environmentId} delegation={followUp} />
              ) : null}
              {conversation.muted && badge > 0 ? (
                <span
                  role="img"
                  aria-label="Muted, unread"
                  className="size-1.5 rounded-full bg-foreground/25 pointer-fine:group-focus-within/row:invisible pointer-fine:group-hover/row:invisible pointer-fine:group-has-data-popup-open/row:invisible"
                />
              ) : (
                <>
                  {badge > 0 ? <UnreadCount count={badge} /> : null}
                  <span className="text-xs text-muted-foreground/70 tabular-nums pointer-fine:group-focus-within/row:invisible pointer-fine:group-hover/row:invisible pointer-fine:group-has-data-popup-open/row:invisible">
                    {agoLabel(conversation.lastActivityAt, now)}
                  </span>
                </>
              )}
            </span>
          </span>
          <span className="truncate text-xs text-muted-foreground">
            {conversation.mentioned ? (
              <span className="font-medium text-primary">[@you] </span>
            ) : null}
            {lastMessageLine(conversation)}
          </span>
        </button>
        {/* Takes the time's place on hover; touch has the open conversation's menu. */}
        <div className="invisible absolute end-1.5 top-1.5 group-focus-within/row:visible group-hover/row:visible has-data-popup-open:visible pointer-coarse:hidden">
          <ConversationMenu conversation={conversation} />
        </div>
      </div>
    </div>
  );
}

export type ConversationListItem =
  | { readonly type: "section"; readonly label: string }
  | {
      readonly type: "conversation";
      readonly conversation: InboxConversation;
      /** The follow-up the row shows: one that waits on you, else the newest open one. */
      readonly followUp: InboxDelegation | undefined;
    };

export function ConversationList({
  environmentId,
  items,
  selectedId,
  handlers,
}: {
  readonly environmentId: EnvironmentId;
  readonly items: ReadonlyArray<ConversationListItem>;
  readonly selectedId: string | null;
  readonly handlers: ConversationHandlers;
}) {
  const now = minuteToMs(useNowMinute());
  // New activity lands on top: a reader at the top sees it, one further down keeps their place.
  const [scrolledDown, setScrolledDown] = useState(false);
  return (
    <LegendList<ConversationListItem>
      data={items}
      keyExtractor={(item) =>
        item.type === "section" ? `section:${item.label}` : item.conversation.id
      }
      getItemType={(item) => item.type}
      ListHeaderComponent={items[0]?.type === "conversation" ? <div className="h-1.5" /> : null}
      extraData={{ selectedId, now, handlers }}
      renderItem={({ item }) =>
        item.type === "section" ? (
          <p className="px-4 pt-3 pb-1 text-xs font-medium text-muted-foreground">{item.label}</p>
        ) : (
          <ConversationRow
            environmentId={environmentId}
            conversation={item.conversation}
            followUp={item.followUp}
            now={now}
            selected={item.conversation.id === selectedId}
            handlers={handlers}
          />
        )
      }
      maintainVisibleContentPosition={{ data: scrolledDown }}
      onScroll={(event) => setScrolledDown(event.nativeEvent.contentOffset.y > 0)}
      estimatedItemSize={56}
      drawDistance={600}
      className={LIST_CLASS}
    />
  );
}
