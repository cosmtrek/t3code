import { type EnvironmentId, ThreadId } from "@t3tools/contracts";
import { invalidatesInbox } from "@t3tools/fork-client/sse";
import { Link, useNavigate, useSearch } from "@tanstack/react-router";
import {
  BotIcon,
  CableIcon,
  CircleCheckIcon,
  ExternalLinkIcon,
  ListFilterIcon,
  MessageSquareIcon,
  MessagesSquareIcon,
  UnplugIcon,
  XIcon,
} from "lucide-react";
import {
  useEffect,
  useEffectEvent,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";

import { RightPanelResizeHandle } from "../../components/preview/RightPanelResizeHandle";
import { Badge } from "../../components/ui/badge";
import { Button } from "../../components/ui/button";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "../../components/ui/empty";
import {
  Menu,
  MenuPopup,
  MenuRadioGroup,
  MenuRadioItem,
  MenuRadioItemIndicator,
  MenuTrigger,
} from "../../components/ui/menu";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "../../components/ui/select";
import { SidebarInset } from "../../components/ui/sidebar";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../../components/ui/tooltip";
import { RESIZABLE_WIDTH_PROPERTY, useResizableWidth } from "../../hooks/useResizableWidth";
import { cn } from "../../lib/utils";
import { BotAvatar } from "../bot/BotAvatar";
import { CHANNEL_STATUS_LABELS, ChannelStatusDot, formatSince } from "../presentation";
import type { DelegationDetail, InboxConversation, InboxDelegation, InboxResponse } from "../types";
import { useForkResource } from "../useForkResource";
import { ConversationPane, forgetPlace, type FocusRequest } from "./ConversationPane";
import { DelegateDialog, type BotHandlers, type DelegateTarget } from "./DelegateDialog";
import { DelegationPane } from "./DelegationPane";
import { IconAction } from "./IconAction";
import { PaneHeader } from "./PaneHeader";
import { ConversationList, type ConversationListItem } from "./InboxList";
import {
  INBOX_FILTERS,
  channelBanner,
  emptyListTitle,
  matchesFilter,
  needsYou,
  skippedNotice,
  type InboxFilter,
} from "./inboxView";
import {
  delegationPath,
  markDelegationSeen,
  setConversationRead,
  settleDelegation,
} from "./itemActions";
import { useInboxOverviews, type EnvironmentInbox } from "./useInboxOverviews";

const ENVIRONMENT_STORAGE_KEY = "t3code:fork-inbox-environment";

function readStoredEnvironment(): string | null {
  try {
    return localStorage.getItem(ENVIRONMENT_STORAGE_KEY);
  } catch {
    return null;
  }
}

function storeEnvironment(environmentId: string) {
  try {
    localStorage.setItem(ENVIRONMENT_STORAGE_KEY, environmentId);
  } catch {
    // Private windows may refuse storage; the choice then lasts for this visit.
  }
}

interface RememberedView {
  readonly channelId: string | null;
  readonly filter: InboxFilter;
  readonly conversationId: string | null;
  readonly opened: { readonly id: string; readonly newSince: string | null };
  readonly heldId: string | null;
}

// Leaving the page unmounts it; coming back opens it where it was left, per environment.
const rememberedViews = new Map<string, Partial<RememberedView>>();

function useRemembered(environmentId: string) {
  const [state, setState] = useState(() => rememberedViews.get(environmentId) ?? {});
  return <K extends keyof RememberedView>(key: K, initial: RememberedView[K]) =>
    [
      (key in state ? state[key] : initial) as RememberedView[K],
      (value: RememberedView[K] | ((current: RememberedView[K]) => RememberedView[K])) => {
        const previous = rememberedViews.get(environmentId) ?? {};
        const current = (key in previous ? previous[key] : initial) as RememberedView[K];
        const updated = typeof value === "function" ? value(current) : value;
        if (Object.is(updated, current)) return;
        const next = { ...previous, [key]: updated };
        rememberedViews.set(environmentId, next);
        setState(next);
      },
    ] as const;
}

/** A conversation to open, from a sidebar row. */
export interface InboxSearch {
  readonly environmentId?: EnvironmentId;
  readonly channelId?: string;
  readonly conversationId?: string;
  readonly messageId?: string;
}

export function InboxPage() {
  const inboxes = useInboxOverviews({ followSync: true });
  const search = useSearch({ from: "/_chat/inbox" });
  const [chosenEnvironment, setChosenEnvironment] = useState<string | null>(readStoredEnvironment);
  if (search.environmentId !== undefined && search.environmentId !== chosenEnvironment) {
    setChosenEnvironment(search.environmentId);
  }
  const inbox =
    inboxes.find((candidate) => candidate.environmentId === chosenEnvironment) ??
    inboxes[0] ??
    null;

  return (
    <SidebarInset className="h-dvh min-h-0 overflow-hidden overscroll-y-none">
      <div className="flex min-h-0 flex-1 flex-col bg-background">
        {inbox ? (
          <EnvironmentInboxView
            key={inbox.environmentId}
            inbox={inbox}
            environmentPicker={
              inboxes.length > 1 ? (
                <Select
                  value={inbox.environmentId}
                  onValueChange={(value) => {
                    if (!value) return;
                    setChosenEnvironment(value);
                    storeEnvironment(value);
                  }}
                >
                  <SelectTrigger aria-label="Environment" size="xs" className="w-auto min-w-0">
                    <SelectValue>{inbox.label}</SelectValue>
                  </SelectTrigger>
                  <SelectPopup>
                    {inboxes.map((candidate) => (
                      <SelectItem key={candidate.environmentId} value={candidate.environmentId}>
                        {candidate.label}
                        {candidate.unreadCount > 0 ? ` (${candidate.unreadCount})` : ""}
                      </SelectItem>
                    ))}
                  </SelectPopup>
                </Select>
              ) : null
            }
          />
        ) : (
          <>
            <PaneHeader edge="list">
              <h1 className="truncate px-1 text-sm font-medium">Inbox</h1>
            </PaneHeader>
            <InboxEmpty
              icon={<CableIcon />}
              title="No channels"
              description="Enable a channel on a connected environment."
              settingsLink
            />
          </>
        )}
      </div>
    </SidebarInset>
  );
}

function InboxEmpty({
  icon,
  title,
  description,
  settingsLink = false,
  children,
}: {
  readonly icon: ReactNode;
  readonly title: string;
  readonly description?: string;
  readonly settingsLink?: boolean;
  readonly children?: ReactNode;
}) {
  return (
    <Empty size="compact">
      <EmptyMedia variant="icon">{icon}</EmptyMedia>
      <EmptyHeader>
        <EmptyTitle>{title}</EmptyTitle>
        {description ? <EmptyDescription>{description}</EmptyDescription> : null}
      </EmptyHeader>
      {settingsLink ? (
        <Button size="sm" variant="outline" render={<Link to="/settings/channels" />}>
          Open settings
        </Button>
      ) : null}
      {children}
    </Empty>
  );
}

function EnvironmentInboxView({
  inbox,
  environmentPicker,
}: {
  readonly inbox: EnvironmentInbox;
  readonly environmentPicker: ReactNode;
}) {
  const environmentId = inbox.environmentId;
  const navigate = useNavigate();
  const listWidth = useResizableWidth({
    storageKey: "t3code:inbox-list-width",
    defaultWidth: 320,
    // The header's name, channel, and two buttons fit down to here.
    minWidth: 280,
    maxWidth: 480,
    edge: "right",
  });
  const delegationWidth = useResizableWidth({
    storageKey: "t3code:inbox-delegation-width",
    defaultWidth: 320,
    minWidth: 304,
    maxWidth: 340,
    edge: "left",
  });
  const remember = useRemembered(environmentId);
  const [channelId, setChannelId] = remember("channelId", null);
  // A sidebar row links here with its conversation, which opens once the listing has it.
  const search = useSearch({ from: "/_chat/inbox" });
  const requested = search.environmentId === environmentId ? search : null;
  const channel =
    inbox.channels.find((candidate) => candidate.id === (requested?.channelId ?? channelId)) ??
    inbox.channels.find((candidate) => candidate.access.read) ??
    inbox.channels[0]!;
  const [filter, setFilter] = remember("filter", "all");
  const [conversationId, setConversationId] = remember("conversationId", null);
  // Opening reads the conversation, so where its new messages start is taken before that.
  const [opened, setOpened] = remember("opened", { id: "", newSince: null });
  // Opened from Needs you, it stays there while open, so reading it does not move it under the pointer.
  const [heldId, setHeldId] = remember("heldId", null);
  const [delegationId, setDelegationId] = useState<string | null>(null);
  const [delegating, setDelegating] = useState<DelegateTarget | null>(null);
  const [focus, setFocus] = useState<FocusRequest | null>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  // Reads sent but not yet read back, shown at once so the list answers the click.
  const [pendingReads, setPendingReads] = useState<ReadonlySet<string>>(new Set());

  const handlers = useForkResource<BotHandlers>(
    channel.access.read ? environmentId : null,
    `/bots/handlers?channelId=${encodeURIComponent(channel.id)}`,
    (event) => (event.type === "bots" && event.scope !== "chat") || event.type === "channels",
  );
  const listing = useForkResource<InboxResponse>(
    channel.access.read ? environmentId : null,
    `/inbox/conversations?channelId=${encodeURIComponent(channel.id)}`,
    (event) => invalidatesInbox(event, channel.id),
  );
  const conversations = (listing.data?.conversations ?? []).map((conversation) =>
    pendingReads.has(conversation.id)
      ? { ...conversation, unread: false, mentioned: false }
      : conversation,
  );
  const delegations = listing.data?.delegations ?? [];
  const conversationDelegations = delegations.filter(
    (candidate) => candidate.conversationId === conversationId,
  );
  const delegation = delegations.find((candidate) => candidate.id === delegationId) ?? null;
  const conversation = conversations.find((candidate) => candidate.id === conversationId) ?? null;
  const detail = useForkResource<DelegationDetail>(
    delegation ? environmentId : null,
    delegation ? delegationPath(channel.id, delegation.id) : null,
    (event) => invalidatesInbox(event, channel.id, delegation?.conversationId),
  );
  const visibleConversations = conversations.filter((candidate) =>
    matchesFilter(filter, candidate.kind),
  );
  const listItems = listItemsFor(visibleConversations, heldId);
  const readOnly = listing.data?.access.stale ?? !channel.access.send;
  const currentDetail = detail.data?.delegation.id === delegation?.id ? detail.data : null;
  const banner = channelBanner(channel);
  const syncedLabel = `${channel.selfName ? `${channel.selfName} · ` : ""}synced ${formatSince(channel.lastSyncAt)}`;

  // Opening is reading. A message that lands while the conversation is open stays unread until
  // the user acts on it again (opens it once more, or starts a reply), so the dot never just blinks.
  const readConversation = async (target: InboxConversation) => {
    if (!target.unread && !target.mentioned) return;
    setPendingReads((current) => new Set(current).add(target.id));
    // The event stream may be down; read the list back rather than wait for the poll.
    if (await setConversationRead(environmentId, target, true)) await listing.refresh();
    setPendingReads((current) => {
      const next = new Set(current);
      next.delete(target.id);
      return next;
    });
  };
  const seeDelegation = async (target: InboxDelegation) => {
    if (target.agentUnseen && (await markDelegationSeen(environmentId, target))) {
      await listing.refresh();
    }
  };
  const closeDelegation = () => setDelegationId(null);
  const selectConversation = (target: InboxConversation, messageId?: string) => {
    setConversationId(target.id);
    setOpened({ id: target.id, newSince: target.unread ? target.readThroughAt : null });
    forgetPlace(environmentId, target);
    setFocus(messageId ? { messageId } : null);
    setDelegationId(null);
    setHeldId(needsYou(target) ? target.id : null);
    void readConversation(target);
  };
  const openRequested = useEffectEvent(() => {
    const target = conversations.find((candidate) => candidate.id === requested?.conversationId);
    setChannelId(channel.id);
    if (target) selectConversation(target, requested?.messageId);
    storeEnvironment(environmentId);
    void navigate({ to: "/inbox", search: {}, replace: true });
  });
  const requestReady = requested !== null && listing.data !== null;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a link's conversation opens once the async listing has loaded it
  useEffect(() => {
    // oxlint-disable-next-line react/set-state-in-effect -- opening reads the conversation on the server, as a click does
    if (requestReady) openRequested();
  }, [requestReady]);
  const selectDelegation = (target: InboxDelegation) => {
    setDelegationId(target.id);
    void seeDelegation(target);
  };
  const showMessage = (target: InboxDelegation) => {
    setFocus({ messageId: target.anchorMessageId });
    // Without room for both, the chat takes the follow-up's place.
    if ((containerRef.current?.clientWidth ?? Infinity) < WIDE_INBOX_PX) setDelegationId(null);
  };
  const closeSettled = (target: InboxDelegation) => {
    setDelegationId((current) => (current === target.id ? null : current));
  };
  const onSettle = async (target: InboxDelegation, settled: boolean) => {
    if (!(await settleDelegation(environmentId, target, settled))) return;
    if (settled) closeSettled(target);
    await listing.refresh();
  };
  let list: ReactNode;
  if (!channel.access.read) {
    list = <InboxEmpty icon={<UnplugIcon />} title="Channel unavailable" settingsLink />;
  } else if (listing.data === null && listing.error) {
    list = <ReadError message={listing.error.message} onRetry={() => void listing.refresh()} />;
  } else if (listing.data === null) {
    list = <p className="px-4 py-6 text-sm text-muted-foreground">Loading…</p>;
  } else if (visibleConversations.length === 0) {
    list = (
      <InboxEmpty icon={<MessagesSquareIcon />} title={emptyListTitle(filter)}>
        {filter === "all" ? null : (
          <Button size="sm" variant="outline" onClick={() => setFilter("all")}>
            Clear filter
          </Button>
        )}
      </InboxEmpty>
    );
  } else {
    list = (
      <ConversationList
        items={listItems}
        selectedId={conversationId}
        handlers={{ onSelect: selectConversation }}
      />
    );
  }

  const delegationOpen = delegation !== null;
  const conversationShown = conversation !== null;

  const drawer = delegation ? (
    <section
      aria-label="Delegation"
      className={cn(
        "relative flex min-h-0 min-w-0 flex-1 flex-col",
        conversation && "@5xl/inbox:w-(--resizable-width) @5xl/inbox:flex-none @5xl/inbox:border-l",
      )}
      style={{ [RESIZABLE_WIDTH_PROPERTY]: `${delegationWidth.width}px` } as CSSProperties}
    >
      {conversation ? (
        <RightPanelResizeHandle
          handlers={delegationWidth.handlers}
          label="Resize the delegation"
          className="hidden @5xl/inbox:block"
        />
      ) : null}
      <DelegationHeader
        environmentId={environmentId}
        delegation={currentDetail?.delegation ?? delegation}
        onSettle={(settled) => void onSettle(delegation, settled)}
        onClose={closeDelegation}
      />
      {currentDetail ? (
        <DelegationPane
          environmentId={environmentId}
          detail={currentDetail}
          onShowMessage={conversation ? () => showMessage(delegation) : undefined}
        />
      ) : detail.error ? (
        <ReadError message={detail.error.message} onRetry={() => void detail.refresh()} />
      ) : (
        <p className="p-4 text-sm text-muted-foreground">Loading…</p>
      )}
    </section>
  ) : null;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div ref={containerRef} className="@container/inbox flex min-h-0 flex-1">
        <section
          aria-label="Conversations"
          className={cn(
            "relative flex min-h-0 w-full flex-col @2xl/inbox:w-(--resizable-width) @2xl/inbox:shrink-0 @2xl/inbox:border-r",
            (conversationShown || delegationOpen) && "@max-2xl/inbox:hidden",
          )}
          style={{ [RESIZABLE_WIDTH_PROPERTY]: `${listWidth.width}px` } as CSSProperties}
        >
          <RightPanelResizeHandle
            handlers={listWidth.handlers}
            label="Resize the list"
            className="-right-1 left-auto hidden @2xl/inbox:block any-pointer-coarse:-right-2 any-pointer-coarse:left-auto"
          />
          <PaneHeader edge="list">
            <h1 className="shrink-0 px-1 text-sm font-medium">Inbox</h1>
            {environmentPicker}
            {inbox.channels.length > 1 ? (
              <Select value={channel.id} onValueChange={(value) => value && setChannelId(value)}>
                <SelectTrigger aria-label="Channel" size="xs" className="w-auto min-w-0">
                  <SelectValue>{channel.name}</SelectValue>
                </SelectTrigger>
                <SelectPopup>
                  {inbox.channels.map((candidate) => (
                    <SelectItem key={candidate.id} value={candidate.id}>
                      <span className="flex min-w-0 items-center gap-2">
                        <span className="truncate">{candidate.name}</span>
                        {candidate.status === "online" ? null : (
                          <ChannelStatusDot status={candidate.status} />
                        )}
                      </span>
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
            ) : null}
            {banner === null ? null : (
              <Tooltip>
                <TooltipTrigger
                  render={
                    <Badge role="status" variant={banner.tone === "error" ? "error" : "warning"} />
                  }
                >
                  <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-current" />
                  {CHANNEL_STATUS_LABELS[channel.status]}
                </TooltipTrigger>
                <TooltipPopup className="max-w-xs">
                  {banner.text} · {syncedLabel}
                </TooltipPopup>
              </Tooltip>
            )}
            <Menu>
              <MenuTrigger
                render={
                  <Button
                    size="xs"
                    variant="ghost-muted"
                    aria-label="Filters"
                    className="ms-auto"
                  />
                }
              >
                <ListFilterIcon />
                {filter === "all" ? null : (
                  <span>{INBOX_FILTERS.find((option) => option.id === filter)?.label}</span>
                )}
              </MenuTrigger>
              <MenuPopup align="end">
                <MenuRadioGroup
                  value={filter}
                  onValueChange={(next) => setFilter(next as InboxFilter)}
                >
                  {INBOX_FILTERS.map((option) => (
                    <MenuRadioItem key={option.id} value={option.id}>
                      <span className="flex min-w-0 items-center gap-2">
                        <span className="min-w-0 flex-1 truncate">{option.label}</span>
                        <MenuRadioItemIndicator />
                      </span>
                    </MenuRadioItem>
                  ))}
                </MenuRadioGroup>
              </MenuPopup>
            </Menu>
          </PaneHeader>
          {listing.data?.truncatedAtPages ? (
            <p className="shrink-0 px-3 pb-1.5 text-xs text-muted-foreground">
              Showing the first {listing.data.truncatedAtPages} pages.
            </p>
          ) : null}
          {listing.data && skippedNotice(listing.data.skipped) ? (
            <p className="shrink-0 px-3 pb-1.5 text-xs text-warning">
              {skippedNotice(listing.data.skipped)}
            </p>
          ) : null}
          <div className="flex min-h-0 flex-1 flex-col overflow-y-auto overscroll-contain">
            {list}
          </div>
        </section>

        {conversation ? (
          <ConversationPane
            environmentId={environmentId}
            conversation={conversation}
            delegations={conversationDelegations}
            selectedDelegationId={delegation?.id ?? null}
            onCloseDelegation={closeDelegation}
            focus={focus}
            newSince={opened.id === conversation.id ? opened.newSince : null}
            readOnly={readOnly}
            capabilities={channel.capabilities}
            refreshOn={(event) => invalidatesInbox(event, channel.id, conversation.id)}
            // With a delegation open, the chat shares the width only on a wide screen.
            className={delegationOpen ? "hidden @5xl/inbox:flex" : "flex"}
            handlers={{
              onBack: () => {
                setConversationId(null);
                setHeldId(null);
                closeDelegation();
              },
              onSelectDelegation: selectDelegation,
              onDelegate: (message, later) =>
                setDelegating({
                  channelId: channel.id,
                  conversation: {
                    id: conversation.id,
                    name: conversation.name,
                    kind: conversation.kind,
                  },
                  message,
                  later,
                }),
              onEngage: () => void readConversation(conversation),
            }}
          />
        ) : delegationOpen ? null : (
          <section className="hidden min-h-0 min-w-0 flex-1 flex-col @2xl/inbox:flex">
            <PaneHeader edge="detail" />
            <InboxEmpty icon={<MessageSquareIcon />} title="No conversation selected" />
          </section>
        )}
        {drawer}
      </div>

      {delegating ? (
        <DelegateDialog
          environmentId={environmentId}
          target={delegating}
          bots={handlers.data?.bots ?? []}
          onClose={() => setDelegating(null)}
          onDelegated={() => {
            setDelegating(null);
            void listing.refresh();
          }}
        />
      ) : null}
    </div>
  );
}

/** Where the conversation and an open follow-up both fit side by side (the `@5xl` breakpoint). */
const WIDE_INBOX_PX = 1024;

/**
 * What waits on you comes first, then the rest, each in the chat app's order. The held
 * conversation keeps its place while it is open. A heading names each group once there are two.
 */
function listItemsFor(
  conversations: ReadonlyArray<InboxConversation>,
  heldId: string | null,
): ReadonlyArray<ConversationListItem> {
  const top: ConversationListItem[] = [];
  const rest: ConversationListItem[] = [];
  for (const conversation of conversations) {
    const item = { type: "conversation" as const, conversation };
    if (conversation.id === heldId || needsYou(conversation)) {
      top.push(item);
    } else rest.push(item);
  }
  if (top.length === 0 || rest.length === 0) return [...top, ...rest];
  return [
    { type: "section", label: "Needs you" },
    ...top,
    { type: "section", label: "Others" },
    ...rest,
  ];
}

export function DelegationHeader({
  environmentId,
  delegation,
  onSettle,
  onClose,
}: {
  readonly environmentId: EnvironmentId;
  readonly delegation: InboxDelegation;
  readonly onSettle: (settled: boolean) => void;
  readonly onClose: () => void;
}) {
  const { handler, thread, settledAt } = delegation;
  return (
    <PaneHeader edge="detail">
      <h3 className="flex min-w-0 flex-1 items-center gap-2 px-1 text-sm font-medium">
        {handler ? (
          <BotAvatar name={handler.name} />
        ) : (
          <BotIcon aria-hidden className="size-4 shrink-0" />
        )}
        <span className="truncate">{handler?.name ?? "Agent"}</span>
      </h3>
      {handler ? (
        <IconAction
          label="Open in Bot"
          render={<Link to="/bots" search={{ environmentId, botId: handler.id }} />}
        >
          <ExternalLinkIcon />
        </IconAction>
      ) : thread && thread.status !== "deleted" ? (
        <IconAction
          label="Open thread"
          render={
            <Link
              to="/$environmentId/$threadId"
              params={{ environmentId, threadId: ThreadId.make(thread.threadId) }}
            />
          }
        >
          <ExternalLinkIcon />
        </IconAction>
      ) : null}
      <IconAction
        label={settledAt === null ? "Settle" : "Reopen"}
        onClick={() => onSettle(settledAt === null)}
      >
        <CircleCheckIcon />
      </IconAction>
      <IconAction label="Close delegation" onClick={onClose}>
        <XIcon />
      </IconAction>
    </PaneHeader>
  );
}

function ReadError({
  message,
  onRetry,
}: {
  readonly message: string;
  readonly onRetry: () => void;
}) {
  return (
    <div className="flex flex-col items-start gap-2 px-4 py-6">
      <p className="text-sm text-destructive-foreground">{message}</p>
      <Button size="sm" variant="outline" onClick={onRetry}>
        Retry
      </Button>
    </div>
  );
}
