import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { invalidatesInbox } from "@t3tools/fork-client/sse";
import { Link, useNavigate, useSearch } from "@tanstack/react-router";
import {
  CableIcon,
  ChevronDownIcon,
  ListFilterIcon,
  MessageSquareIcon,
  MessagesSquareIcon,
  SearchIcon,
  TriangleAlertIcon,
  UnplugIcon,
  XIcon,
} from "lucide-react";
import {
  Fragment,
  useEffect,
  useEffectEvent,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";

import { RightPanelResizeHandle } from "../../components/preview/RightPanelResizeHandle";
import { Button } from "../../components/ui/button";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "../../components/ui/empty";
import { InputGroup, InputGroupAddon, InputGroupInput } from "../../components/ui/input-group";
import {
  Menu,
  MenuCheckboxItem,
  MenuGroup,
  MenuGroupLabel,
  MenuPopup,
  MenuRadioGroup,
  MenuRadioItem,
  MenuRadioItemIndicator,
  MenuSeparator,
  MenuTrigger,
} from "../../components/ui/menu";
import { SidebarInset } from "../../components/ui/sidebar";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../../components/ui/tooltip";
import { RESIZABLE_WIDTH_PROPERTY, useResizableWidth } from "../../hooks/useResizableWidth";
import { cn } from "../../lib/utils";
import { useQuietThreadShells } from "../../state/entities";
import { rememberBot } from "../bot/BotsPage";
import { CHANNEL_STATUS_LABELS, ChannelStatusDot, UnreadCount, formatSince } from "../presentation";
import type { InboxConversation, InboxDelegation, InboxResponse } from "../types";
import { useForkResource } from "../useForkResource";
import { ConversationPane, forgetPlace, type FocusRequest } from "./ConversationPane";
import { DelegateDialog, type BotHandlers, type DelegateTarget } from "./DelegateDialog";
import { resolveFollowUpThreadStatus } from "./followUpStatus";
import { PaneHeader } from "./PaneHeader";
import { ConversationList, type ConversationListItem } from "./InboxList";
import {
  INBOX_FILTERS,
  channelBanner,
  emptyListTitle,
  followUpMarkerState,
  matchesFilter,
  matchesSearch,
  mostPressingFollowUpState,
  needsYou,
  skippedNotice,
  type InboxFilter,
  type OpenFollowUpState,
} from "./inboxView";
import { markDelegationSeen, setConversationRead, settleDelegation } from "./itemActions";
import { useChannelReplyDrafts } from "./replyDrafts";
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
  readonly onlyOpenFollowUp: boolean;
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

  const selectEnvironmentChannel = (nextEnvironmentId: EnvironmentId, nextChannelId: string) => {
    const previous = rememberedViews.get(nextEnvironmentId) ?? {};
    rememberedViews.set(nextEnvironmentId, { ...previous, channelId: nextChannelId });
    setChosenEnvironment(nextEnvironmentId);
    storeEnvironment(nextEnvironmentId);
  };

  return (
    <SidebarInset className="h-dvh min-h-0 overflow-hidden overscroll-y-none">
      <div className="flex min-h-0 flex-1 flex-col bg-background">
        {inbox ? (
          <EnvironmentInboxView
            key={inbox.environmentId}
            inbox={inbox}
            inboxes={inboxes}
            onSelectEnvironmentChannel={selectEnvironmentChannel}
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
  inboxes,
  onSelectEnvironmentChannel,
}: {
  readonly inbox: EnvironmentInbox;
  readonly inboxes: ReadonlyArray<EnvironmentInbox>;
  readonly onSelectEnvironmentChannel: (
    nextEnvironmentId: EnvironmentId,
    nextChannelId: string,
  ) => void;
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
  const [onlyOpenFollowUp, setOnlyOpenFollowUp] = remember("onlyOpenFollowUp", false);
  const [query, setQuery] = useState("");
  const [queryChannelId, setQueryChannelId] = useState(channel.id);
  if (queryChannelId !== channel.id) {
    setQueryChannelId(channel.id);
    setQuery("");
  }
  const [conversationId, setConversationId] = remember("conversationId", null);
  // Opening reads the conversation, so where its new messages start is taken before that.
  const [opened, setOpened] = remember("opened", { id: "", newSince: null });
  // Opened from Needs you, it stays there while open, so reading it does not move it under the pointer.
  const [heldId, setHeldId] = remember("heldId", null);
  const [delegating, setDelegating] = useState<DelegateTarget | null>(null);
  const [focus, setFocus] = useState<FocusRequest | null>(null);
  // Reads sent but not yet read back, shown at once so the list answers the click.
  const [pendingReads, setPendingReads] = useState<ReadonlySet<string>>(new Set());

  const drafts = useChannelReplyDrafts(environmentId, channel.id);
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
  const shells = useQuietThreadShells();
  const shellsByKey = new Map(shells.map((shell) => [`${shell.environmentId}:${shell.id}`, shell]));
  const openFollowUpStatesByConversation = new Map<string, OpenFollowUpState[]>();
  const openFollowUpIds = new Set<string>();
  for (const delegation of delegations) {
    if (delegation.settledAt !== null) continue;
    openFollowUpIds.add(delegation.conversationId);
    const shell =
      !delegation.handler && delegation.thread
        ? shellsByKey.get(`${environmentId}:${delegation.thread.threadId}`)
        : null;
    const state = followUpMarkerState(delegation, resolveFollowUpThreadStatus(delegation, shell));
    if (state === "done") continue;
    const list = openFollowUpStatesByConversation.get(delegation.conversationId) ?? [];
    list.push(state);
    openFollowUpStatesByConversation.set(delegation.conversationId, list);
  }
  const openFollowUpByConversation = new Map<string, OpenFollowUpState>();
  for (const [id, states] of openFollowUpStatesByConversation) {
    const pressing = mostPressingFollowUpState(states);
    if (pressing !== null) openFollowUpByConversation.set(id, pressing);
  }
  const conversationDelegations = delegations.filter(
    (candidate) => candidate.conversationId === conversationId,
  );
  const conversation = conversations.find((candidate) => candidate.id === conversationId) ?? null;
  const isFiltered = filter !== "all" || onlyOpenFollowUp;
  const hasSearch = query.trim().length > 0;
  const visibleConversations = conversations.filter(
    (candidate) =>
      matchesFilter(filter, candidate.kind) &&
      (!onlyOpenFollowUp || openFollowUpIds.has(candidate.id)) &&
      matchesSearch(candidate, query, drafts.get(candidate.id)),
  );
  const listItems = listItemsFor(visibleConversations, heldId, openFollowUpByConversation);
  const readOnly = listing.data?.access.stale ?? !channel.access.send;
  const banner = channelBanner(channel);
  const syncedLabel = `${channel.selfName ? `${channel.selfName} · ` : ""}synced ${formatSince(channel.lastSyncAt)}`;
  const totalChannels = inboxes.reduce((sum, item) => sum + item.channels.length, 0);
  const otherChannelAttention = inboxes.some((candidateInbox) =>
    candidateInbox.channels.some(
      (candidateChannel) =>
        !(candidateInbox.environmentId === environmentId && candidateChannel.id === channel.id) &&
        (candidateChannel.unreadCount ?? 0) > 0,
    ),
  );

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
  const selectConversation = (target: InboxConversation, messageId?: string) => {
    setConversationId(target.id);
    setOpened({ id: target.id, newSince: target.unread ? target.readThroughAt : null });
    forgetPlace(environmentId, target);
    setFocus(messageId ? { messageId } : null);
    setHeldId(needsYou(target, openFollowUpByConversation.get(target.id)) ? target.id : null);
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
  const openDelegation = (target: InboxDelegation) => {
    if (target.handler) rememberBot(environmentId, target.handler.id);
    void seeDelegation(target);
  };
  const onSettle = async (target: InboxDelegation, settled: boolean) => {
    if (!(await settleDelegation(environmentId, target, settled))) return;
    await listing.refresh();
  };
  const clearFilters = () => {
    setFilter("all");
    setOnlyOpenFollowUp(false);
    setQuery("");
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
      <InboxEmpty
        icon={<MessagesSquareIcon />}
        title={emptyListTitle(filter, { hasSearch, onlyOpenFollowUp })}
      >
        {hasSearch || isFiltered ? (
          <Button size="sm" variant="outline" onClick={clearFilters}>
            {hasSearch && !isFiltered
              ? "Clear search"
              : hasSearch
                ? "Clear search and filters"
                : "Clear filter"}
          </Button>
        ) : null}
      </InboxEmpty>
    );
  } else {
    list = (
      <ConversationList
        items={listItems}
        selectedId={conversationId}
        drafts={drafts}
        handlers={{ onSelect: selectConversation }}
      />
    );
  }

  const conversationShown = conversation !== null;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="@container/inbox flex min-h-0 flex-1">
        <section
          aria-label="Conversations"
          className={cn(
            "relative flex min-h-0 w-full flex-col @2xl/inbox:w-(--resizable-width) @2xl/inbox:shrink-0 @2xl/inbox:border-r",
            conversationShown && "@max-2xl/inbox:hidden",
          )}
          style={{ [RESIZABLE_WIDTH_PROPERTY]: `${listWidth.width}px` } as CSSProperties}
        >
          <RightPanelResizeHandle
            handlers={listWidth.handlers}
            label="Resize the list"
            className="-right-1 left-auto hidden @2xl/inbox:block any-pointer-coarse:-right-2 any-pointer-coarse:left-auto"
          />
          <PaneHeader edge="list">
            {totalChannels <= 1 ? (
              <div className="flex min-w-0 flex-1 items-baseline gap-1.5 px-1">
                <h1 className="truncate text-sm font-medium text-foreground">{channel.name}</h1>
                <span className="shrink-0 text-xs text-muted-foreground/70">Inbox</span>
              </div>
            ) : (
              <div className="flex min-w-0 flex-1 items-center">
                <Menu>
                  <MenuTrigger render={<Button size="xs" variant="ghost" aria-label="Channel" />}>
                    <span className="max-w-44 truncate text-sm font-medium">{channel.name}</span>
                    {otherChannelAttention ? (
                      <span
                        role="img"
                        aria-label="Other channels need you"
                        className="size-1.5 shrink-0 rounded-full bg-primary"
                      />
                    ) : null}
                    <ChevronDownIcon />
                  </MenuTrigger>
                  <MenuPopup align="start">
                    <MenuRadioGroup
                      value={`${environmentId}\u0000${channel.id}`}
                      onValueChange={(value) => {
                        const separator = value.indexOf("\u0000");
                        if (separator === -1) return;
                        const nextEnv = value.slice(0, separator) as EnvironmentId;
                        const nextChannel = value.slice(separator + 1);
                        if (nextEnv === environmentId) setChannelId(nextChannel);
                        else onSelectEnvironmentChannel(nextEnv, nextChannel);
                      }}
                    >
                      {inboxes.map((candidateInbox, index) => {
                        const items = candidateInbox.channels.map((candidateChannel) => {
                          const count = candidateChannel.unreadCount ?? 0;
                          return (
                            <MenuRadioItem
                              key={`${candidateInbox.environmentId}\u0000${candidateChannel.id}`}
                              value={`${candidateInbox.environmentId}\u0000${candidateChannel.id}`}
                            >
                              <span className="flex min-w-0 items-center gap-2">
                                <span className="min-w-0 flex-1 truncate">
                                  {candidateChannel.name}
                                </span>
                                {candidateChannel.status === "online" ? null : (
                                  <ChannelStatusDot status={candidateChannel.status} />
                                )}
                                {count > 0 ? <UnreadCount count={count} /> : null}
                                <MenuRadioItemIndicator />
                              </span>
                            </MenuRadioItem>
                          );
                        });
                        if (inboxes.length === 1) return items;
                        return (
                          <Fragment key={candidateInbox.environmentId}>
                            {index > 0 ? <MenuSeparator /> : null}
                            <MenuGroup>
                              <MenuGroupLabel>{candidateInbox.label}</MenuGroupLabel>
                              {items}
                            </MenuGroup>
                          </Fragment>
                        );
                      })}
                    </MenuRadioGroup>
                  </MenuPopup>
                </Menu>
              </div>
            )}
            <div className="ms-auto flex shrink-0 items-center gap-0.5">
              {banner === null ? null : (
                <Tooltip>
                  <TooltipTrigger
                    render={
                      <Button
                        size="icon-xs"
                        variant="ghost-muted"
                        role="status"
                        aria-label={CHANNEL_STATUS_LABELS[channel.status]}
                      />
                    }
                  >
                    <TriangleAlertIcon
                      className={banner.tone === "error" ? "text-error-foreground" : "text-warning"}
                    />
                  </TooltipTrigger>
                  <TooltipPopup className="max-w-xs">
                    {banner.text} · {syncedLabel}
                  </TooltipPopup>
                </Tooltip>
              )}
              <div className="relative">
                <Menu>
                  <MenuTrigger
                    render={<Button size="icon-xs" variant="ghost-muted" aria-label="Filters" />}
                  >
                    <ListFilterIcon className={isFiltered ? "text-primary" : undefined} />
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
                    <MenuSeparator />
                    <MenuCheckboxItem
                      checked={onlyOpenFollowUp}
                      indicatorPlacement="end"
                      onCheckedChange={(checked) => setOnlyOpenFollowUp(checked)}
                    >
                      Has open follow-up
                    </MenuCheckboxItem>
                  </MenuPopup>
                </Menu>
                {isFiltered ? (
                  <span
                    aria-hidden
                    data-filter-active="true"
                    className="pointer-events-none absolute top-0.5 end-0.5 size-1.5 rounded-full bg-primary"
                  />
                ) : null}
              </div>
            </div>
          </PaneHeader>
          {channel.access.read ? (
            <div className="shrink-0 border-b border-border/60 px-2 py-1.5">
              <InputGroup variant="ghost">
                <InputGroupAddon align="inline-start">
                  <SearchIcon aria-hidden className="text-muted-foreground" />
                </InputGroupAddon>
                {/* Native search inputs clear on Escape even during IME composition. */}
                <InputGroupInput
                  type="text"
                  role="searchbox"
                  size="compact"
                  aria-label="Search conversations"
                  placeholder="Search conversations…"
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                  onKeyDown={(event) => {
                    if (
                      event.key !== "Escape" ||
                      event.nativeEvent.isComposing ||
                      event.keyCode === 229 ||
                      query.length === 0
                    ) {
                      return;
                    }
                    event.preventDefault();
                    event.stopPropagation();
                    setQuery("");
                  }}
                />
                {query.length > 0 ? (
                  <InputGroupAddon align="inline-end">
                    <Button
                      type="button"
                      size="icon-xs"
                      variant="ghost-muted"
                      aria-label="Clear search"
                      onClick={() => setQuery("")}
                    >
                      <XIcon />
                    </Button>
                  </InputGroupAddon>
                ) : null}
              </InputGroup>
            </div>
          ) : null}
          {listing.data?.truncatedAtPages ? (
            <p className="shrink-0 px-3 py-1.5 text-xs text-muted-foreground">
              Showing the first {listing.data.truncatedAtPages} pages.
            </p>
          ) : null}
          {listing.data && skippedNotice(listing.data.skipped) ? (
            <p className="shrink-0 px-3 py-1.5 text-xs text-warning">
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
            focus={focus}
            newSince={opened.id === conversation.id ? opened.newSince : null}
            readOnly={readOnly}
            capabilities={channel.capabilities}
            refreshOn={(event) => invalidatesInbox(event, channel.id, conversation.id)}
            className="flex"
            handlers={{
              onBack: () => {
                setConversationId(null);
                setHeldId(null);
              },
              onOpenDelegation: openDelegation,
              onSettleDelegation: onSettle,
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
        ) : (
          <section className="hidden min-h-0 min-w-0 flex-1 flex-col @2xl/inbox:flex">
            <PaneHeader edge="detail" />
            <InboxEmpty icon={<MessageSquareIcon />} title="No conversation selected" />
          </section>
        )}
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

/**
 * What waits on you comes first, then the rest, each in the chat app's order. The held
 * conversation keeps its place while it is open. A heading names each group once there are two.
 */
function listItemsFor(
  conversations: ReadonlyArray<InboxConversation>,
  heldId: string | null,
  openFollowUpByConversation: ReadonlyMap<string, OpenFollowUpState>,
): ReadonlyArray<ConversationListItem> {
  const top: ConversationListItem[] = [];
  const rest: ConversationListItem[] = [];
  for (const conversation of conversations) {
    const followUpState = openFollowUpByConversation.get(conversation.id) ?? null;
    const item = { type: "conversation" as const, conversation, followUpState };
    if (conversation.id === heldId || needsYou(conversation, followUpState)) {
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

function ReadError({
  message,
  onRetry,
}: {
  readonly message: string;
  readonly onRetry: () => void;
}) {
  return (
    <div className="flex flex-col items-start gap-2 px-4 py-6">
      <p className="text-sm text-error-foreground">{message}</p>
      <Button size="sm" variant="outline" onClick={onRetry}>
        Retry
      </Button>
    </div>
  );
}
