import {
  mentionsIn,
  replyModes,
  type ReplyMode,
  withMention,
} from "@t3tools/fork-client/inbox-draft";
import { ThreadId, type EnvironmentId } from "@t3tools/contracts";
import { Link } from "@tanstack/react-router";
import {
  ArrowDownIcon,
  ArrowLeftIcon,
  BellOffIcon,
  ChevronDownIcon,
  CircleAlertIcon,
  ExternalLinkIcon,
  ForwardIcon,
  MessageSquareReplyIcon,
  MessagesSquareIcon,
  PaperclipIcon,
  ReplyIcon,
  TriangleAlertIcon,
  XIcon,
} from "lucide-react";
import {
  Fragment,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import { flushSync } from "react-dom";

import { Alert, AlertAction, AlertDescription } from "../../components/ui/alert";
import { Badge } from "../../components/ui/badge";
import { Button } from "../../components/ui/button";
import { observeResize } from "../../lib/observeResize";
import { cn } from "../../lib/utils";
import { BotAvatar } from "../bot/BotAvatar";
import { forkRequest } from "../forkApiAccess";
import type {
  ConversationKind,
  ConversationResponse,
  InboxConversation,
  InboxDelegation,
  InboxMessage,
  Mention,
  Upload,
} from "../types";
import { useForkResource, type ForkRefreshFilter } from "../useForkResource";
import { FollowUpMarker } from "./FollowUpMarker";
import { FollowUpsPopover } from "./FollowUpsPopover";
import { IconAction } from "./IconAction";
import { useFormatTimestamp } from "../presentation";
import { ConversationMenu } from "./InboxList";
import {
  conversationRows,
  gistOf,
  mentionSuggestions,
  mergeConversationPages,
  mergeThreadReplies,
  nameOrUnknown,
  quoteOfMessage,
  skippedNotice,
  topicsOf,
  withoutMention,
  type ConversationRow,
  type Topic,
  type OlderPages,
} from "./inboxView";
import { AuthorAvatar, isSystemNotice, MessageView, needsYouMark } from "./MessageView";
import { PaneHeader } from "./PaneHeader";
import { readMentionable, sendReply } from "./sendReply";
import { ReplyBox, useSendKey } from "./ReplyBox";
import { loadReply, replyDraftKey, saveReply } from "./replyDrafts";

export interface ConversationPaneHandlers {
  readonly onBack: () => void;
  readonly onOpenDelegation: (delegation: InboxDelegation) => void;
  readonly onSettleDelegation: (delegation: InboxDelegation, settled: boolean) => Promise<void>;
  /** Delegate, to a bot or an Agent, starting at `message`; `later` is what the chat shows after it. */
  readonly onDelegate: (message: InboxMessage, later: ReadonlyArray<InboxMessage>) => void;
  /** The user acts in the conversation, such as starting a reply: what arrived since is read. */
  readonly onEngage: () => void;
}

/** Scroll the chat to a message; each request is its own object, so asking again scrolls again. */
export interface FocusRequest {
  readonly messageId: string;
}

/** What the reply box should hold; a new `nonce` replaces what it holds. */
interface ReplyRequest {
  readonly nonce: number;
  /** The conversation it is for; opening another drops it. */
  readonly conversationKey: string;
  readonly replyTo: ReplyTarget | null;
}

export interface ReplyTarget {
  readonly messageId: string;
  readonly quote: string;
  /** Null for an adapter that places a reply itself. */
  readonly inThread: boolean | null;
  /** The chat app takes either a quote or a thread reply here. */
  readonly canSwitch: boolean;
  /** Whom a quote reply names, as the chat app does. */
  readonly mention: Mention | null;
}

/** A quote reply names whom it answers, as the chat app does. */
function namedInReply(canMention: boolean, target: ReplyTarget | null, text: string) {
  return canMention && target?.inThread === false && target.mention !== null
    ? withMention(text, target.mention.name)
    : text;
}

function replyTargetOf(
  kind: ConversationKind,
  message: InboxMessage,
  modes: ReadonlyArray<ReplyMode> | null,
  mode: ReplyMode | null,
): ReplyTarget {
  return {
    messageId: message.id,
    quote: quoteOfMessage(message),
    inThread: modes === null || mode === null ? null : mode === "thread",
    canSwitch: modes !== null && modes.length > 1,
    mention:
      kind === "dm" || message.author.isSelf
        ? null
        : { userId: message.author.id, name: message.author.name },
  };
}

/** A file picked for the reply; `uploadId` is null while it is on its way to the adapter. */
interface AttachedFile {
  readonly key: number;
  readonly name: string;
  readonly uploadId: string | null;
}

const MAX_ATTACHMENTS = 9;

let replyNonce = 0;
/** Tells one reply request, or one attached file, from the next. */
const nextReplyNonce = () => ++replyNonce;

/** Replies a folded topic shows under its post, as the chat app does. */
const FOLDED_REPLIES = 2;
const REPLIES_TOGGLE =
  "inline-flex min-h-6 cursor-pointer items-center gap-1 rounded-md bg-foreground/5 px-1.5 text-xs text-muted-foreground outline-none hover:bg-foreground/8 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset";

/**
 * Open replies, placed from the message text column: the rail runs down the center of the
 * message's 2rem avatar, and each reply's avatar lines up with the message's text.
 */
const REPLY_RAIL = "-ms-6.5 flex flex-col border-s border-border/70 ps-3.75";

/** Older messages load once the reader scrolls this close to the top. */
const LOAD_OLDER_PX = 200;
const AT_BOTTOM_PX = 24;
/** How many older pages to read looking for a delegation's first message before giving up. */
const FIND_FOCUS_PAGES = 5;
/** A same-author message this soon after the last one reads as its continuation. */
const CONTINUED_WITHIN_MS = 5 * 60_000;
/** A quiet spell this long gets a time line between messages, as the chat app draws it. */
const TIME_BREAK_MS = 60 * 60_000;
/** The jump to the newest message shows once the reader is this far above it. */
const JUMP_AFTER_PX = 400;

const isAtBottom = (container: HTMLElement) =>
  container.scrollHeight - container.scrollTop - container.clientHeight < AT_BOTTOM_PX;

/** The message at the top of the view and how far below the top it sat; null is the bottom. */
type Place = { readonly messageId: string; readonly offset: number } | null;
// The pane unmounts when the page is left or the narrow layout hides it; it comes back here.
const places = new Map<string, Place>();
const placeKey = (environmentId: string, channelId: string, conversationId: string) =>
  `${environmentId}\u0000${channelId}\u0000${conversationId}`;
/** Opening a conversation from the list starts at its new messages, not where it was left. */
export const forgetPlace = (environmentId: string, conversation: InboxConversation) =>
  places.delete(placeKey(environmentId, conversation.channelId, conversation.id));

function placeOf(container: HTMLElement): Place | undefined {
  if (isAtBottom(container)) return null;
  const box = container.getBoundingClientRect();
  // Probe a little way down in case the top edge falls in the gap between two messages.
  for (const dy of [1, 12, 24, 48]) {
    const hit = document
      .elementFromPoint(box.left + box.width / 2, box.top + dy)
      ?.closest<HTMLElement>("[data-message-id]");
    if (hit && container.contains(hit)) {
      return {
        messageId: hit.dataset.messageId!,
        offset: hit.getBoundingClientRect().top - box.top,
      };
    }
  }
  return undefined;
}

/** The conversation as a chat, with the reply box under it. */
export function ConversationPane({
  environmentId,
  conversation,
  contextLabel,
  delegations,
  focus,
  newSince,
  readOnly,
  capabilities,
  handlers,
  refreshOn,
  className,
}: {
  readonly environmentId: EnvironmentId;
  readonly conversation: InboxConversation;
  /** Compact `Channel · Kind` (and `Environment` when multi-env) context shown under the title. */
  readonly contextLabel?: string | undefined;
  readonly delegations: ReadonlyArray<InboxDelegation>;
  /** A message the user asked to see, scrolled to and marked; null opens at the reading place. */
  readonly focus: FocusRequest | null;
  /** The read mark when the reader opened the conversation; what came after it is new. */
  readonly newSince: string | null;
  readonly readOnly: boolean;
  /** The optional parts of the protocol the channel's adapter implements. */
  readonly capabilities: ReadonlyArray<string>;
  readonly handlers: ConversationPaneHandlers;
  readonly refreshOn: ForkRefreshFilter;
  readonly className?: string;
}) {
  const sectionRef = useRef<HTMLElement>(null);
  const shown = useShown(sectionRef);
  const conversationKey = `${conversation.channelId}\u0000${conversation.id}`;
  const [request, setRequest] = useState<ReplyRequest | null>(null);
  // A reply box opened later for this conversation would apply it again over a sent or saved reply.
  if (request !== null && request.conversationKey !== conversationKey) setRequest(null);
  const modesOf = (message: InboxMessage) =>
    replyModes(conversation.kind, message, capabilities.includes("quotes"));
  const replyTo = (message: InboxMessage, mode: ReplyMode | null) =>
    setRequest({
      nonce: nextReplyNonce(),
      conversationKey,
      replyTo: replyTargetOf(conversation.kind, message, modesOf(message), mode),
    });
  return (
    <section
      ref={sectionRef}
      aria-label="Conversation"
      className={cn("min-h-0 min-w-0 flex-1 flex-col", className)}
    >
      <PaneHeader edge="detail">
        <Button
          size="icon-xs"
          variant="ghost"
          aria-label="Back to the list"
          className="@2xl/inbox:hidden"
          onClick={handlers.onBack}
        >
          <ArrowLeftIcon />
        </Button>
        <div className="flex min-w-0 flex-1 flex-col justify-center px-1">
          <div className="flex min-w-0 items-center gap-1.5">
            <h2 className="truncate text-sm leading-tight font-medium">
              {nameOrUnknown(conversation.name)}
            </h2>
            {conversation.muted ? (
              <BellOffIcon
                className="size-3.5 shrink-0 text-muted-foreground/70"
                aria-label="Muted"
              />
            ) : null}
          </div>
          {contextLabel ? (
            <p className="truncate text-2xs leading-tight text-muted-foreground">{contextLabel}</p>
          ) : null}
        </div>
        <FollowUpsPopover
          environmentId={environmentId}
          delegations={delegations}
          onOpen={handlers.onOpenDelegation}
          onSettle={handlers.onSettleDelegation}
        />
        <ConversationMenu conversation={conversation} />
      </PaneHeader>
      {shown ? (
        <ConversationMessages
          key={conversationKey}
          environmentId={environmentId}
          conversation={conversation}
          delegations={delegations}
          focus={focus}
          newSince={newSince}
          readOnly={readOnly}
          handlers={handlers}
          replyModesOf={modesOf}
          onReply={replyTo}
          refreshOn={refreshOn}
        />
      ) : (
        <div className="flex-1" />
      )}
      <Composer
        key={`composer\u0000${conversationKey}`}
        environmentId={environmentId}
        conversation={conversation}
        request={request}
        disabled={readOnly}
        capabilities={capabilities}
        onEngage={handlers.onEngage}
      />
    </section>
  );
}

function useShown(ref: RefObject<HTMLElement | null>): boolean {
  const [shown, setShown] = useState(false);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a container query hides the pane; only layout knows whether it shows
  useEffect(() => {
    const element = ref.current;
    if (element === null) return;
    return observeResize(element, ([entry]) => setShown((entry?.contentRect.width ?? 0) > 0));
  }, [ref]);
  return shown;
}

function ConversationMessages({
  environmentId,
  conversation,
  delegations,
  focus,
  newSince,
  readOnly,
  handlers,
  replyModesOf,
  onReply,
  refreshOn,
}: {
  readonly environmentId: EnvironmentId;
  readonly conversation: InboxConversation;
  readonly delegations: ReadonlyArray<InboxDelegation>;
  readonly focus: FocusRequest | null;
  readonly newSince: string | null;
  readonly readOnly: boolean;
  readonly handlers: ConversationPaneHandlers;
  readonly replyModesOf: (message: InboxMessage) => ReadonlyArray<ReplyMode> | null;
  readonly onReply: (message: InboxMessage, mode: ReplyMode | null) => void;
  readonly refreshOn: ForkRefreshFilter;
}) {
  const path = `/inbox/conversation?${new URLSearchParams({
    channelId: conversation.channelId,
    conversationId: conversation.id,
  }).toString()}`;
  const newest = useForkResource<ConversationResponse>(environmentId, path, refreshOn);
  const formatTimestamp = useFormatTimestamp();
  const [older, setOlder] = useState<OlderPages | null>(null);
  const [olderStatus, setOlderStatus] = useState<{
    readonly loading: boolean;
    readonly error: string | null;
  }>({ loading: false, error: null });
  const loadingOlder = useRef(false);
  const scrollRef = useRef<HTMLDivElement>(null);
  const key = placeKey(environmentId, conversation.channelId, conversation.id);
  const focusMessageId = focus?.messageId ?? null;
  // Coming back to a conversation keeps the reader's place over the focus it was opened with.
  const restore = useRef<{
    readonly place: Place | undefined;
    focus: FocusRequest | null | undefined;
  }>({
    place: places.get(key),
    focus: places.has(key) ? focus : undefined,
  });
  // Distance from the bottom to keep while older messages are added above.
  const restoreFromBottom = useRef<number | null>(null);
  const atBottom = useRef(true);
  /** Threads the reader opened, or closed after one opened by itself. */
  const [toggledThreads, setToggledThreads] = useState<ReadonlySet<string>>(new Set());
  /** Replies fetched on demand when a root's replyCount exceeds what is loaded on the timeline. */
  const [loadedThreads, setLoadedThreads] = useState<
    ReadonlyMap<
      string,
      {
        readonly loading: boolean;
        readonly error: string | null;
        readonly messages: ReadonlyArray<InboxMessage> | null;
      }
    >
  >(() => new Map());
  const loadingThreads = useRef<Set<string>>(new Set());
  /** Message whose inline touch action strip is open on coarse-pointer devices. */
  const [touchActionsId, setTouchActionsId] = useState<string | null>(null);
  const newLine = useRef<HTMLLIElement>(null);
  /** Scrolled away from the newest message, and whether the new ones are still below. */
  const [away, setAway] = useState<{ readonly far: boolean; readonly newBelow: boolean }>({
    far: false,
    newBelow: false,
  });

  const merged = newest.data ? mergeConversationPages(newest.data, older) : null;
  const rows = merged ? conversationRows(merged.messages, delegations) : [];
  const loaded = merged !== null;
  const firstNew =
    newSince === null
      ? -1
      : rows.findIndex(
          (row) =>
            !row.message.author.isSelf && Date.parse(row.message.createdAt) > Date.parse(newSince),
        );
  const newCount =
    firstNew === -1 ? 0 : rows.slice(firstNew).filter((row) => !row.message.author.isSelf).length;

  const loadOlder = async () => {
    const cursor = merged?.nextCursor ?? null;
    if (merged === null || cursor === null || loadingOlder.current) return;
    const base = merged.messages;
    loadingOlder.current = true;
    setOlderStatus({ loading: true, error: null });
    const page = await forkRequest<ConversationResponse>(
      environmentId,
      `${path}&${new URLSearchParams({ cursor }).toString()}`,
    ).catch((cause: unknown) => (cause instanceof Error ? cause.message : String(cause)));
    loadingOlder.current = false;
    if (typeof page === "string") {
      setOlderStatus({ loading: false, error: page });
      return;
    }
    const container = scrollRef.current;
    restoreFromBottom.current =
      container === null ? null : container.scrollHeight - container.scrollTop;
    const known = new Set(base.map((message) => message.id));
    setOlder({
      messages: [...page.messages.filter((message) => !known.has(message.id)), ...base],
      nextCursor: page.nextCursor,
    });
    setOlderStatus({ loading: false, error: null });
  };

  // Runs after every render: it keeps the reader's place as older messages land above, and a
  // reader at the bottom there as new ones arrive.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- adjusts the DOM's scroll position to content React just laid out
  useLayoutEffect(() => {
    const container = scrollRef.current;
    if (container === null) return;
    if (restoreFromBottom.current !== null) {
      const top = container.scrollHeight - restoreFromBottom.current;
      // Writing scrollTop stops a fling; the browser's scroll anchoring has often kept it already.
      if (Math.abs(container.scrollTop - top) >= 1) container.scrollTop = top;
      restoreFromBottom.current = null;
    } else if (atBottom.current) {
      container.scrollTop = container.scrollHeight;
    }
  });

  // The focused message may be older than the pages read; read back a few pages to find it.
  const focusShown = rows.some(
    (row) =>
      row.message.id === focusMessageId ||
      row.thread.some((reply) => reply.message.id === focusMessageId),
  );
  const searched = useRef({ id: focusMessageId, pages: 0 });
  const canSearch =
    loaded &&
    focusMessageId !== null &&
    !focusShown &&
    merged.nextCursor !== null &&
    !olderStatus.loading &&
    olderStatus.error === null;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reads older pages from the server until the focused message is among them
  useEffect(() => {
    if (!canSearch) return;
    if (searched.current.id !== focusMessageId) {
      searched.current = { id: focusMessageId, pages: 0 };
    }
    if (searched.current.pages >= FIND_FOCUS_PAGES) return;
    searched.current.pages += 1;
    void loadOlder();
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- scrolls the DOM to the newly focused message; refreshes must not pull a reader away
  useEffect(() => {
    const container = scrollRef.current;
    if (container === null || !loaded) return;
    const { place } = restore.current;
    restore.current = { place: undefined, focus: restore.current.focus };
    if (place !== undefined) {
      const anchor =
        place === null
          ? null
          : container.querySelector(`[data-message-id="${CSS.escape(place.messageId)}"]`);
      if (place === null) container.scrollTop = container.scrollHeight;
      else if (anchor) {
        container.scrollTop +=
          anchor.getBoundingClientRect().top - container.getBoundingClientRect().top - place.offset;
      }
      if (place === null || anchor) {
        atBottom.current = isAtBottom(container);
        return;
      }
      // The message was on a page not read again; open as if new.
      restore.current.focus = undefined;
    }
    if (focus === restore.current.focus) return;
    restore.current.focus = undefined;
    const target =
      focusShown && focusMessageId !== null
        ? container.querySelector(`[data-message-id="${CSS.escape(focusMessageId)}"]`)
        : null;
    if (target) target.scrollIntoView({ block: "nearest" });
    // Opens where the reader left off, as the chat app does.
    else if (focusMessageId === null && newLine.current) newLine.current.scrollIntoView();
    else container.scrollTop = container.scrollHeight;
    atBottom.current = isAtBottom(container);
  }, [focus, focusMessageId, loaded, focusShown]);

  const chainedFollowUps = new Map<string, InboxDelegation>();
  for (const delegation of delegations) {
    if (delegation.scope !== "chain") continue;
    const existing = chainedFollowUps.get(delegation.anchorMessageId);
    if (!existing || (existing.settledAt !== null && delegation.settledAt === null)) {
      chainedFollowUps.set(delegation.anchorMessageId, delegation);
    }
  }
  const toolbarFor = (row: ConversationRow, later: ReadonlyArray<ConversationRow>) => {
    const onDelegate = () =>
      handlers.onDelegate(
        row.message,
        later.map((next) => next.message),
      );
    const existing =
      row.delegations.find((delegation) => delegation.settledAt === null) ??
      row.delegations[0] ??
      (row.message.rootId ? chainedFollowUps.get(row.message.rootId) : undefined);
    return (
      <MessageToolbar
        environmentId={environmentId}
        message={row.message}
        readOnly={readOnly}
        followUp={existing}
        onOpenFollowUp={handlers.onOpenDelegation}
        replyModes={replyModesOf(row.message)}
        onReply={(mode) => onReply(row.message, mode)}
        onDelegate={onDelegate}
      />
    );
  };
  const markersFor = (row: ConversationRow) =>
    row.delegations.length > 0
      ? row.delegations.map((delegation) => (
          <FollowUpMarker
            key={delegation.id}
            environmentId={environmentId}
            delegation={delegation}
            onOpen={handlers.onOpenDelegation}
          />
        ))
      : null;

  const loadThreadReplies = async (rootId: string) => {
    if (loadingThreads.current.has(rootId)) return;
    loadingThreads.current.add(rootId);
    setLoadedThreads((current) => {
      const next = new Map(current);
      next.set(rootId, {
        loading: true,
        error: null,
        messages: current.get(rootId)?.messages ?? null,
      });
      return next;
    });
    const page = await forkRequest<ConversationResponse>(
      environmentId,
      `${path}&${new URLSearchParams({ root: rootId }).toString()}`,
    ).catch((cause: unknown) => (cause instanceof Error ? cause.message : String(cause)));
    loadingThreads.current.delete(rootId);
    if (typeof page === "string") {
      setLoadedThreads((current) => {
        const next = new Map(current);
        next.set(rootId, {
          loading: false,
          error: page,
          messages: current.get(rootId)?.messages ?? null,
        });
        return next;
      });
      return;
    }
    setLoadedThreads((current) => {
      const next = new Map(current);
      next.set(rootId, { loading: false, error: null, messages: page.messages });
      return next;
    });
  };

  const isOpen = (id: string, replies: ReadonlyArray<ConversationRow>) => {
    const holdsFocus = replies.some((reply) => reply.message.id === focusMessageId);
    // A thread opens by itself for the message a delegation points at.
    return toggledThreads.has(id) ? !holdsFocus : holdsFocus;
  };
  const toggle = (id: string, shouldLoad = false) => {
    setToggledThreads((current) => {
      const next = new Set(current);
      if (!next.delete(id)) next.add(id);
      return next;
    });
    if (shouldLoad) void loadThreadReplies(id);
  };

  const existingFollowUpFor = (row: ConversationRow) =>
    row.delegations.find((delegation) => delegation.settledAt === null) ??
    row.delegations[0] ??
    (row.message.rootId ? chainedFollowUps.get(row.message.rootId) : undefined);

  const messageRow = (
    row: ConversationRow,
    previous: ConversationRow | undefined,
    later: ReadonlyArray<ConversationRow>,
    rootId: string | null,
    post = false,
    replies: ReactNode = null,
  ) => {
    const continued =
      previous !== undefined &&
      previous.message.author.id === row.message.author.id &&
      !isSystemNotice(previous.message) &&
      !needsYouMark(row.message) &&
      Date.parse(row.message.createdAt) - Date.parse(previous.message.createdAt) <
        CONTINUED_WITHIN_MS;
    const Row = post ? "div" : "li";
    // A reply to its own thread's root has the context already.
    const quoteShown = !(rootId !== null && row.message.replyTo?.id === rootId);
    const interactive = post || !isSystemNotice(row.message);
    const touchActive = interactive && touchActionsId === row.message.id;
    return (
      <Row
        key={row.message.id}
        data-message-id={row.message.id}
        className={cn(
          "group/message relative flex min-w-0 scroll-mt-4 flex-col rounded-lg px-2.5",
          continued ? "py-0.5" : "py-1.5",
          // A topic's post starts its card, which already sets it apart.
          !continued && !(post && rootId === null) && "mt-1",
          row.message.id === focusMessageId
            ? "bg-primary/6"
            : touchActive
              ? "pointer-coarse:bg-foreground/5 hover:bg-foreground/3"
              : "hover:bg-foreground/3",
        )}
        onClick={
          interactive
            ? (event) => {
                const ownerWindow = event.currentTarget.ownerDocument.defaultView;
                if (!ownerWindow?.matchMedia("(pointer: coarse)").matches) return;
                if (ownerWindow.getSelection()?.toString()) return;
                const target = event.target as HTMLElement | null;
                if (
                  target?.closest(
                    "a, button, input, textarea, video, [role='button'], [role='link']",
                  )
                ) {
                  return;
                }
                setTouchActionsId((current) =>
                  current === row.message.id ? null : row.message.id,
                );
              }
            : undefined
        }
      >
        <MessageView
          environmentId={environmentId}
          channelId={conversation.channelId}
          message={row.message}
          continued={continued}
          post={post}
          quote={quoteShown ? row.quote : null}
          quoteImage={quoteShown ? row.quoteImage : null}
        >
          {markersFor(row)}
          {replies}
        </MessageView>
        {interactive ? (
          <div className="pointer-coarse:hidden absolute end-2 -top-3 z-10 has-data-popup-open:z-20">
            {toolbarFor(row, later)}
          </div>
        ) : null}
        {touchActive ? (
          <MessageTouchActions
            environmentId={environmentId}
            message={row.message}
            readOnly={readOnly}
            followUp={existingFollowUpFor(row)}
            replyModes={replyModesOf(row.message)}
            onOpenFollowUp={(delegation) => {
              setTouchActionsId(null);
              handlers.onOpenDelegation(delegation);
            }}
            onReply={(mode) => {
              setTouchActionsId(null);
              onReply(row.message, mode);
            }}
            onDelegate={() => {
              setTouchActionsId(null);
              handlers.onDelegate(
                row.message,
                later.map((next) => next.message),
              );
            }}
          />
        ) : null}
      </Row>
    );
  };

  /** A topic as the chat app shows it: the post, then its newest replies until opened. */
  const topic = ({ id, post, heading, replies }: Topic) => {
    const threadState = loadedThreads.get(id);
    const topicReplies = mergeThreadReplies(
      id,
      replies,
      threadState?.messages ?? null,
      delegations,
      merged?.messages ?? [],
    );
    const open = isOpen(id, topicReplies);
    const folded = topicReplies.slice(-FOLDED_REPLIES);
    // The adapter's count includes replies older than the pages read.
    const totalReplies = Math.max(post?.message.replyCount ?? 0, topicReplies.length);
    const earlier = totalReplies - folded.length;
    const needsFetch =
      totalReplies > topicReplies.length &&
      (threadState === undefined || threadState.error !== null);
    return (
      // Each topic is its own card, as the chat app draws a topic group.
      <li key={id} className="flex min-w-0 flex-col rounded-xl bg-foreground/5 p-1">
        {post ? (
          messageRow(post, undefined, topicReplies, null, true)
        ) : (
          <TopicHeading heading={heading} />
        )}
        {totalReplies > 0 ? (
          // Flush with the post's text, so the topic reads as one column.
          <div className="ms-13 flex min-w-0 flex-col items-start gap-1 pe-1 pb-1.5">
            {open ? (
              <>
                <button
                  type="button"
                  className={REPLIES_TOGGLE}
                  aria-expanded
                  onClick={() => toggle(id)}
                >
                  <span className="tabular-nums">
                    {totalReplies} {totalReplies === 1 ? "reply" : "replies"}
                  </span>
                  <ChevronDownIcon className="size-3.5 rotate-180" />
                </button>
                <div className={cn(REPLY_RAIL, "min-w-0 self-stretch")}>
                  {threadState?.loading ? (
                    <p className="px-2.5 py-1.5 text-xs text-muted-foreground">Loading replies…</p>
                  ) : null}
                  {threadState?.error ? (
                    <div className="flex items-center gap-2 px-2.5 py-1.5 text-xs">
                      <span className="text-error-foreground">{threadState.error}</span>
                      <Button
                        type="button"
                        size="xs"
                        variant="ghost-muted"
                        onClick={() => void loadThreadReplies(id)}
                      >
                        Retry
                      </Button>
                    </div>
                  ) : null}
                  {topicReplies.map((reply, at) =>
                    messageRow(reply, topicReplies[at - 1], topicReplies.slice(at + 1), id, true),
                  )}
                </div>
              </>
            ) : (
              <>
                {earlier > 0 ? (
                  <button
                    type="button"
                    className={REPLIES_TOGGLE}
                    aria-expanded={false}
                    onClick={() => toggle(id, needsFetch)}
                  >
                    <span className="tabular-nums">
                      {folded.length === 0
                        ? `${totalReplies} ${totalReplies === 1 ? "reply" : "replies"}`
                        : `${earlier} earlier ${earlier === 1 ? "reply" : "replies"}`}
                    </span>
                    {topicReplies.slice(0, earlier).some((reply) => reply.message.mentionsSelf) ? (
                      <Badge size="sm">@you</Badge>
                    ) : null}
                    <ChevronDownIcon className="size-3.5" />
                  </button>
                ) : null}
                {folded.map((reply) => (
                  <button
                    key={reply.message.id}
                    type="button"
                    className="group/reply flex min-h-6 w-full min-w-0 cursor-pointer items-center gap-1.5 rounded-md px-1.5 text-left text-xs outline-none hover:bg-foreground/5 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
                    onClick={() => toggle(id, needsFetch)}
                  >
                    <span className="max-w-1/3 shrink-0 truncate font-medium text-foreground">
                      {nameOrUnknown(reply.message.author.name)}
                    </span>
                    <span
                      className={cn(
                        "min-w-0 truncate transition-colors duration-120",
                        reply.message.mentionsSelf
                          ? "text-primary"
                          : "text-muted-foreground group-hover/reply:text-foreground",
                      )}
                    >
                      {gistOf(reply.message)}
                    </span>
                  </button>
                ))}
              </>
            )}
          </div>
        ) : null}
      </li>
    );
  };

  if (merged === null) {
    return (
      <p
        className={cn(
          "flex-1 p-4 text-sm",
          newest.error ? "text-error-foreground" : "text-muted-foreground",
        )}
      >
        {newest.error ? newest.error.message : "Loading…"}
      </p>
    );
  }

  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      <div
        ref={scrollRef}
        className="scrollbar-gutter-both min-h-0 flex-1 overflow-y-auto overscroll-contain"
        onScroll={(event) => {
          const container = event.currentTarget;
          atBottom.current = isAtBottom(container);
          // Older messages may land before the next render; keep the place the reader has now.
          if (restoreFromBottom.current !== null) {
            restoreFromBottom.current = container.scrollHeight - container.scrollTop;
          }
          const place = placeOf(container);
          if (place !== undefined) places.set(key, place);
          const viewBottom = container.scrollTop + container.clientHeight;
          const far = container.scrollHeight - viewBottom > JUMP_AFTER_PX;
          const newBelow = newLine.current !== null && newLine.current.offsetTop > viewBottom;
          // Re-rendering the whole chat on every scroll frame is what makes scrolling stutter.
          setAway((current) =>
            current.far === far && current.newBelow === newBelow ? current : { far, newBelow },
          );
          if (container.scrollTop < LOAD_OLDER_PX && !olderStatus.error) void loadOlder();
        }}
      >
        <div className="mx-auto w-full max-w-(--chat-content-max-width)">
          {merged.nextCursor !== null ? (
            <div className="flex justify-center pt-3">
              <Button
                size="xs"
                variant="ghost-muted"
                disabled={olderStatus.loading}
                onClick={() => void loadOlder()}
              >
                {olderStatus.loading
                  ? "Loading…"
                  : olderStatus.error
                    ? "Could not load earlier messages; retry"
                    : "Load earlier messages"}
              </Button>
            </div>
          ) : null}
          {newest.data && skippedNotice(newest.data.skipped) ? (
            <p className="px-4 pt-3 text-xs text-warning">{skippedNotice(newest.data.skipped)}</p>
          ) : null}
          {conversation.kind === "topic_group" ? (
            <ol className="flex flex-col gap-3 px-3 py-4">{topicsOf(rows).map(topic)}</ol>
          ) : (
            <ol className="flex flex-col px-2 py-3">
              {rows.map((row, index) => {
                const threadState = loadedThreads.get(row.message.id);
                const threadRows = mergeThreadReplies(
                  row.message.id,
                  row.thread,
                  threadState?.messages ?? null,
                  delegations,
                  merged.messages,
                );
                const open = isOpen(row.message.id, threadRows);
                const replies = Math.max(row.message.replyCount ?? 0, threadRows.length);
                const needsFetch =
                  replies > threadRows.length &&
                  (threadState === undefined || threadState.error !== null);
                const previous = rows[index - 1];
                const timeBreak =
                  previous !== undefined &&
                  Date.parse(row.message.createdAt) - Date.parse(previous.message.createdAt) >=
                    TIME_BREAK_MS;
                return (
                  <Fragment key={row.message.id}>
                    {timeBreak ? (
                      <li
                        role="separator"
                        className="mt-4 self-center text-xs text-muted-foreground/70 tabular-nums"
                      >
                        {formatTimestamp(row.message.createdAt)}
                      </li>
                    ) : null}
                    {index === firstNew ? (
                      <li
                        ref={newLine}
                        role="separator"
                        className="mt-4 flex items-center gap-3 text-xs text-primary"
                      >
                        <span className="h-px flex-1 bg-primary/40" />
                        New messages
                        <span className="h-px flex-1 bg-primary/40" />
                      </li>
                    ) : null}
                    {messageRow(
                      row,
                      timeBreak || index === firstNew ? undefined : previous,
                      rows.slice(index + 1),
                      null,
                      false,
                      replies > 0 ? (
                        <button
                          type="button"
                          className={REPLIES_TOGGLE}
                          aria-expanded={open}
                          onClick={() => toggle(row.message.id, !open && needsFetch)}
                        >
                          <span className="tabular-nums">
                            {replies} {replies === 1 ? "reply" : "replies"}
                          </span>
                          {!open && threadRows.some((reply) => reply.message.mentionsSelf) ? (
                            <Badge size="sm">@you</Badge>
                          ) : null}
                          <ChevronDownIcon className={cn("size-3.5", open && "rotate-180")} />
                        </button>
                      ) : null,
                    )}
                    {open &&
                    (threadRows.length > 0 || threadState?.loading || threadState?.error) ? (
                      <li className="ms-13 flex min-w-0 flex-col">
                        <ol className={REPLY_RAIL}>
                          {threadState?.loading ? (
                            <li className="px-2.5 py-1.5 text-xs text-muted-foreground">
                              Loading replies…
                            </li>
                          ) : null}
                          {threadState?.error ? (
                            <li className="flex items-center gap-2 px-2.5 py-1.5 text-xs">
                              <span className="text-error-foreground">{threadState.error}</span>
                              <Button
                                type="button"
                                size="xs"
                                variant="ghost-muted"
                                onClick={() => void loadThreadReplies(row.message.id)}
                              >
                                Retry
                              </Button>
                            </li>
                          ) : null}
                          {threadRows.map((reply, at) =>
                            messageRow(
                              reply,
                              threadRows[at - 1],
                              threadRows.slice(at + 1),
                              row.message.id,
                            ),
                          )}
                        </ol>
                      </li>
                    ) : null}
                  </Fragment>
                );
              })}
            </ol>
          )}
        </div>
      </div>
      {away.far ? (
        <div className="pointer-events-none absolute inset-x-0 bottom-3 flex justify-center px-3">
          <div className="flex w-full max-w-(--chat-content-max-width) justify-end">
            <div className="pointer-events-auto">
              <Button
                size="sm"
                variant="glass"
                onClick={() => {
                  const container = scrollRef.current;
                  if (container === null) return;
                  container.scrollTop = container.scrollHeight;
                }}
              >
                <ArrowDownIcon />
                {away.newBelow && newCount > 0
                  ? `${newCount} new ${newCount === 1 ? "message" : "messages"}`
                  : "Latest"}
              </Button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}

/** A topic whose post is not loaded: the post as its replies quote it, in the post's place. */
function TopicHeading({ heading }: { readonly heading: Topic["heading"] }) {
  return (
    <div className="grid min-w-0 grid-cols-[2rem_minmax(0,1fr)] items-start gap-2.5 px-2.5 py-1.5">
      {heading?.author ? <AuthorAvatar name={heading.author} /> : <span />}
      <div className="flex min-w-0 flex-col gap-0.5">
        {heading?.author ? (
          <span className="truncate text-sm font-semibold text-foreground">
            {nameOrUnknown(heading.author)}
          </span>
        ) : null}
        <p className="line-clamp-2 text-sm text-muted-foreground wrap-anywhere">
          {/* Not "earlier": the reply toggle under it already counts earlier replies. */}
          {heading?.text ?? "Original post not loaded"}
        </p>
      </div>
    </div>
  );
}

function MessageToolbar({
  environmentId,
  message,
  readOnly,
  replyModes: modes,
  onReply,
  onDelegate,
  followUp,
  onOpenFollowUp,
}: {
  readonly environmentId: EnvironmentId;
  readonly message: InboxMessage;
  readonly readOnly: boolean;
  readonly replyModes: ReadonlyArray<ReplyMode> | null;
  readonly onReply: (mode: ReplyMode | null) => void;
  readonly onDelegate: () => void;
  readonly followUp: InboxDelegation | undefined;
  readonly onOpenFollowUp: (delegation: InboxDelegation) => void;
}) {
  const both = modes !== null && modes.length > 1;
  const followUpAction = followUp?.handler ? (
    <IconAction
      label={`Open in ${followUp.handler.name}`}
      render={
        <Link
          to="/bots"
          search={{ environmentId, botId: followUp.handler.id }}
          onClick={() => onOpenFollowUp(followUp)}
        />
      }
    >
      <BotAvatar name={followUp.handler.name} size="sm" />
    </IconAction>
  ) : followUp?.thread && followUp.thread.status !== "deleted" ? (
    <IconAction
      label="Open thread"
      render={
        <Link
          to="/$environmentId/$threadId"
          params={{ environmentId, threadId: ThreadId.make(followUp.thread.threadId) }}
          onClick={() => onOpenFollowUp(followUp)}
        />
      }
    >
      <MessagesSquareIcon />
    </IconAction>
  ) : (
    <IconAction label="Delegate" disabled={readOnly} onClick={onDelegate}>
      <ForwardIcon className="size-4" />
    </IconAction>
  );
  return (
    <div className="pointer-events-none flex gap-0.5 rounded-full border bg-popover px-1 py-0.5 opacity-0 shadow-sm group-focus-within/message:pointer-events-auto group-focus-within/message:opacity-100 group-hover/message:pointer-events-auto group-hover/message:opacity-100 has-data-popup-open:pointer-events-auto has-data-popup-open:opacity-100">
      <IconAction
        label="Reply"
        disabled={readOnly}
        onClick={() => onReply(both ? "quote" : (modes?.[0] ?? null))}
      >
        {/* An open arrow reads smaller than the framed glyphs beside it. */}
        <ReplyIcon className="size-4" />
      </IconAction>
      {both ? (
        <IconAction label="Reply in thread" disabled={readOnly} onClick={() => onReply("thread")}>
          <MessageSquareReplyIcon />
        </IconAction>
      ) : null}
      {followUpAction}
      {message.openUrl ? (
        <IconAction
          label="Open in app"
          render={<a href={message.openUrl} target="_blank" rel="noreferrer noopener" />}
        >
          <ExternalLinkIcon />
        </IconAction>
      ) : null}
    </div>
  );
}

function MessageTouchActions({
  environmentId,
  message,
  readOnly,
  replyModes: modes,
  onReply,
  onDelegate,
  followUp,
  onOpenFollowUp,
}: {
  readonly environmentId: EnvironmentId;
  readonly message: InboxMessage;
  readonly readOnly: boolean;
  readonly replyModes: ReadonlyArray<ReplyMode> | null;
  readonly onReply: (mode: ReplyMode | null) => void;
  readonly onDelegate: () => void;
  readonly followUp: InboxDelegation | undefined;
  readonly onOpenFollowUp: (delegation: InboxDelegation) => void;
}) {
  const both = modes !== null && modes.length > 1;
  const followUpAction = followUp?.handler ? (
    <Button
      size="xs"
      variant="ghost-muted"
      render={
        <Link
          to="/bots"
          search={{ environmentId, botId: followUp.handler.id }}
          onClick={() => onOpenFollowUp(followUp)}
        />
      }
    >
      <BotAvatar name={followUp.handler.name} size="sm" />
      Open in {followUp.handler.name}
    </Button>
  ) : followUp?.thread && followUp.thread.status !== "deleted" ? (
    <Button
      size="xs"
      variant="ghost-muted"
      render={
        <Link
          to="/$environmentId/$threadId"
          params={{ environmentId, threadId: ThreadId.make(followUp.thread.threadId) }}
          onClick={() => onOpenFollowUp(followUp)}
        />
      }
    >
      <MessagesSquareIcon />
      Open thread
    </Button>
  ) : (
    <Button type="button" size="xs" variant="ghost-muted" disabled={readOnly} onClick={onDelegate}>
      <ForwardIcon />
      Delegate
    </Button>
  );
  return (
    <div
      role="toolbar"
      aria-label="Message actions"
      className="ms-10.5 mt-1 flex flex-wrap items-center gap-1"
    >
      <Button
        type="button"
        size="xs"
        variant="ghost-muted"
        disabled={readOnly}
        onClick={() => onReply(both ? "quote" : (modes?.[0] ?? null))}
      >
        <ReplyIcon />
        Reply
      </Button>
      {both ? (
        <Button
          type="button"
          size="xs"
          variant="ghost-muted"
          disabled={readOnly}
          onClick={() => onReply("thread")}
        >
          <MessageSquareReplyIcon />
          Reply in thread
        </Button>
      ) : null}
      {followUpAction}
      {message.openUrl ? (
        <Button
          size="xs"
          variant="ghost-muted"
          render={<a href={message.openUrl} target="_blank" rel="noreferrer noopener" />}
        >
          <ExternalLinkIcon />
          Open in app
        </Button>
      ) : null}
    </div>
  );
}

interface ComposerError {
  readonly message: string;
  readonly tone: "error" | "warning";
  readonly retryable: boolean;
}

function Composer({
  environmentId,
  conversation,
  request,
  disabled,
  capabilities,
  onEngage,
}: {
  readonly environmentId: EnvironmentId;
  readonly conversation: InboxConversation;
  readonly request: ReplyRequest | null;
  readonly disabled: boolean;
  readonly capabilities: ReadonlyArray<string>;
  readonly onEngage: () => void;
}) {
  const canMention = capabilities.includes("mentions");
  const canMarkdown = capabilities.includes("markdown");
  const canAttach = capabilities.includes("attachments");
  const storageKey = replyDraftKey(environmentId, conversation.channelId, conversation.id);
  const [saved] = useState(() => loadReply(storageKey));
  const [applied, setApplied] = useState<number | null>(null);
  const [text, setText] = useState(saved?.text ?? "");
  const [replyTo, setReplyTo] = useState<ReplyTarget | null>(saved?.replyTo ?? null);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<ComposerError | null>(null);
  // What the user types is sent as typed unless they ask for Markdown.
  const [markdown, setMarkdown] = useState(false);
  const [files, setFiles] = useState<ReadonlyArray<AttachedFile>>([]);
  const fileInputRef = useRef<HTMLInputElement>(null);
  // Null until the reply first holds an `@`.
  const [people, setPeople] = useState<ReadonlyArray<Mention> | null>(null);
  const [caret, setCaret] = useState(0);
  /** The highlighted suggestion, and the `@` whose suggestions Escape closed. */
  const [activeSuggestion, setActiveSuggestion] = useState(0);
  const [dismissedAt, setDismissedAt] = useState<number | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  /** Answers `next` instead, taking back the mention the current quote reply put in front. */
  const retarget = (next: ReplyTarget | null) => {
    const named = canMention && replyTo?.inThread === false ? replyTo.mention : null;
    const base = named === null ? text : withoutMention(text, named.name);
    const nextText = namedInReply(canMention, next, base);
    setReplyTo(next);
    setText(nextText);
    setCaret(nextText.length);
  };
  if (request !== null && request.nonce !== applied) {
    setApplied(request.nonce);
    retarget(request.replyTo);
  }
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- moves DOM focus into the reply box when the user picks a message to answer
  useEffect(() => {
    const textarea = textareaRef.current;
    if (applied === null || textarea === null) return;
    textarea.focus();
    textarea.setSelectionRange(textarea.value.length, textarea.value.length);
  }, [applied]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- mirrors the reply into browser storage
  useEffect(() => {
    saveReply(storageKey, { text, replyTo });
  }, [storageKey, text, replyTo]);

  const readPeople = async () => {
    if (!canMention) return [];
    const next = await readMentionable(environmentId, conversation);
    // A failed read keeps who was known: the message still goes out, with fewer mentions.
    if (next === null) return people ?? [];
    setPeople(next);
    return next;
  };
  const wantPeople = (value: string) => {
    if (canMention && people === null && value.includes("@")) void readPeople();
  };

  const attach = (picked: ReadonlyArray<File>) => {
    const added = picked.slice(0, MAX_ATTACHMENTS - files.length).map((file) => ({
      key: nextReplyNonce(),
      name: file.name,
      file,
    }));
    if (added.length < picked.length) {
      setError({
        message: `Attach up to ${MAX_ATTACHMENTS} files.`,
        tone: "error",
        retryable: false,
      });
    }
    setFiles((current) => [
      ...current,
      ...added.map(({ key, name }) => ({ key, name, uploadId: null })),
    ]);
    for (const { key, name, file } of added) {
      const path = `/inbox/upload?${new URLSearchParams({ channelId: conversation.channelId, name }).toString()}`;
      void forkRequest<Upload>(environmentId, path, { method: "POST", file }).then(
        (uploaded) =>
          setFiles((current) =>
            current.map((entry) =>
              entry.key === key ? { ...entry, uploadId: uploaded.uploadId } : entry,
            ),
          ),
        (cause: unknown) => {
          setFiles((current) => current.filter((entry) => entry.key !== key));
          setError({
            message: `Could not attach ${name}: ${cause instanceof Error ? cause.message : String(cause)}`,
            tone: "error",
            retryable: false,
          });
        },
      );
    }
  };
  const uploading = files.some((entry) => entry.uploadId === null);
  // Whom a quote reply names may be older than the messages read for people.
  const withReplied = (known: ReadonlyArray<Mention>) =>
    replyTo?.mention ? [...known, replyTo.mention] : known;
  const mentions = mentionsIn(text, withReplied(people ?? []));
  const found = mentionSuggestions(text, caret, people ?? []);
  const suggestions = found !== null && found.start !== dismissedAt ? found : null;
  const active =
    suggestions === null ? 0 : Math.min(activeSuggestion, suggestions.people.length - 1);
  const complete = (person: Mention) => {
    if (suggestions === null) return;
    const head = `${text.slice(0, suggestions.start)}@${person.name} `;
    // The caret can only be placed once the textarea holds the new text.
    flushSync(() => {
      setText(head + text.slice(caret));
      setCaret(head.length);
    });
    textareaRef.current?.focus();
    textareaRef.current?.setSelectionRange(head.length, head.length);
  };

  const send = async () => {
    setSending(true);
    setError(null);
    // Read again at send, so someone who wrote a moment ago can be mentioned.
    const result = await sendReply(environmentId, {
      conversation,
      text,
      replyTo,
      markdown: canMarkdown && markdown,
      people: text.includes("@") ? withReplied(await readPeople()) : [],
      attachments: files,
    });
    setSending(false);
    if ("failure" in result) {
      setError({
        message: result.failure,
        tone: result.deliveryUnknown ? "warning" : "error",
        retryable: true,
      });
      return;
    }
    setText("");
    setReplyTo(null);
    setMarkdown(false);
    setFiles([]);
  };

  const sendKey = useSendKey();
  const canSend =
    !disabled && !sending && !uploading && (text.trim().length > 0 || files.length > 0);
  const status =
    mentions.length > 0 ? (
      <span className="text-muted-foreground">
        Notifies {mentions.map((mention) => mention.name).join(", ")}
      </span>
    ) : null;
  return (
    <form
      className="shrink-0 px-3 pb-3"
      onFocus={() => {
        onEngage();
        wantPeople(text);
      }}
      onSubmit={(event) => {
        event.preventDefault();
        if (canSend) void send();
      }}
    >
      <div className="relative mx-auto flex w-full max-w-(--chat-content-max-width) flex-col gap-2">
        {error ? (
          <Alert variant={error.tone} size="compact" controlAlignment="first-line">
            {error.tone === "warning" ? <TriangleAlertIcon /> : <CircleAlertIcon />}
            <AlertDescription>
              <p className="whitespace-normal wrap-anywhere">{error.message}</p>
            </AlertDescription>
            <AlertAction>
              {error.retryable ? (
                <Button
                  type="button"
                  size="xs"
                  variant="ghost"
                  disabled={!canSend}
                  onClick={() => void send()}
                >
                  Retry
                </Button>
              ) : null}
              <Button
                type="button"
                size="icon-xs"
                variant="ghost"
                aria-label="Dismiss error"
                onClick={() => setError(null)}
              >
                <XIcon />
              </Button>
            </AlertAction>
          </Alert>
        ) : null}
        <ReplyBox
          ref={textareaRef}
          aria-label="Reply"
          value={text}
          mentions={mentions.map((mention) => mention.name)}
          disabled={disabled}
          placeholder={disabled ? "Sending is off" : `Message ${nameOrUnknown(conversation.name)}`}
          onChange={(event) => {
            setText(event.target.value);
            setCaret(event.target.selectionStart);
            setActiveSuggestion(0);
            wantPeople(event.target.value);
          }}
          onSelect={(event) => setCaret(event.currentTarget.selectionStart)}
          onPaste={(event) => {
            // A pasted screenshot arrives as a file; pasted text is left to the textarea.
            if (!canAttach || event.clipboardData.files.length === 0) return;
            event.preventDefault();
            attach([...event.clipboardData.files]);
          }}
          onKeyDown={(event) => {
            if (suggestions !== null && !event.metaKey && !event.ctrlKey) {
              const count = suggestions.people.length;
              const pick = suggestions.people[active];
              if (event.key === "ArrowDown" || event.key === "ArrowUp") {
                event.preventDefault();
                setActiveSuggestion((active + (event.key === "ArrowDown" ? 1 : count - 1)) % count);
                return;
              }
              if ((event.key === "Enter" || event.key === "Tab") && !event.shiftKey && pick) {
                event.preventDefault();
                complete(pick);
                return;
              }
              if (event.key === "Escape") {
                event.preventDefault();
                setDismissedAt(suggestions.start);
                return;
              }
            }
            if (sendKey.isSend(event)) {
              event.preventDefault();
              event.currentTarget.form?.requestSubmit();
            }
          }}
          above={
            replyTo !== null || files.length > 0 ? (
              <>
                {replyTo !== null ? (
                  <div className="flex min-w-0 items-center gap-2">
                    <p className="min-w-0 flex-1 truncate text-xs text-muted-foreground">
                      {replyTo.inThread === true ? "Replying in thread to" : "Replying to"}{" "}
                      {replyTo.quote}
                    </p>
                    {replyTo.canSwitch ? (
                      <Button
                        type="button"
                        size="xs"
                        variant="ghost-muted"
                        onClick={() =>
                          retarget({ ...replyTo, inThread: replyTo.inThread !== true })
                        }
                      >
                        {replyTo.inThread === true ? "Quote instead" : "Reply in thread"}
                      </Button>
                    ) : null}
                    <Button
                      type="button"
                      size="icon-xs"
                      variant="ghost-muted"
                      aria-label="Send as a new message"
                      onClick={() => retarget(null)}
                    >
                      <XIcon />
                    </Button>
                  </div>
                ) : null}
                {files.length > 0 ? (
                  <ul className="flex flex-wrap gap-1" aria-label="Attached files">
                    {files.map((entry) => (
                      <li
                        key={entry.key}
                        className="flex min-w-0 items-center gap-1 rounded-md border border-border/70 py-0.5 ps-2 pe-0.5 text-xs"
                      >
                        <span className="max-w-48 truncate">{entry.name}</span>
                        {entry.uploadId === null ? (
                          <span className="text-muted-foreground">Uploading…</span>
                        ) : null}
                        <Button
                          type="button"
                          size="icon-xs"
                          variant="ghost-muted"
                          aria-label={`Remove ${entry.name}`}
                          onClick={() => setFiles(files.filter((other) => other.key !== entry.key))}
                        >
                          <XIcon />
                        </Button>
                      </li>
                    ))}
                  </ul>
                ) : null}
              </>
            ) : null
          }
          status={status}
          actions={
            <>
              {canMarkdown ? (
                <IconAction
                  type="button"
                  label="Send as Markdown"
                  variant={markdown ? "outline" : "ghost-muted"}
                  aria-pressed={markdown}
                  disabled={disabled}
                  onClick={() => setMarkdown(!markdown)}
                >
                  <MarkdownIcon />
                </IconAction>
              ) : null}
              {canAttach ? (
                <>
                  <input
                    ref={fileInputRef}
                    type="file"
                    multiple
                    hidden
                    onChange={(event) => {
                      attach([...(event.target.files ?? [])]);
                      // The same file can be picked again after it was removed.
                      event.target.value = "";
                    }}
                  />
                  <IconAction
                    type="button"
                    label="Attach files"
                    disabled={disabled || files.length >= MAX_ATTACHMENTS}
                    onClick={() => fileInputRef.current?.click()}
                  >
                    <PaperclipIcon />
                  </IconAction>
                </>
              ) : null}
            </>
          }
          sending={sending}
          canSend={canSend}
        />
        {suggestions !== null ? (
          // Above the reply box over the messages, as the chat app opens its picker.
          <div
            role="listbox"
            aria-label="People to mention"
            className="absolute inset-x-0 bottom-full z-20 mb-1 flex flex-col rounded-lg border border-border/70 bg-popover p-1 text-popover-foreground shadow-lg"
          >
            <p className="px-2 py-1 text-xs text-muted-foreground">People in this chat</p>
            {suggestions.people.map((person, index) => (
              <button
                key={person.userId}
                type="button"
                role="option"
                aria-selected={index === active}
                className={cn(
                  "cursor-pointer rounded-md px-2 py-1.5 text-left text-sm",
                  index === active ? "bg-accent" : "hover:bg-accent/50",
                )}
                // Keeps the caret in the textarea, where `complete` reads it.
                onMouseDown={(event) => event.preventDefault()}
                onMouseEnter={() => setActiveSuggestion(index)}
                onClick={() => complete(person)}
              >
                {person.name}
              </button>
            ))}
          </div>
        ) : null}
      </div>
    </form>
  );
}

/** The Markdown mark, drawn like the lucide icons around it; lucide has none. */
function MarkdownIcon() {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <rect x="2" y="5" width="20" height="14" rx="2" />
      <path d="M6 15V9l3 3 3-3v6" />
      <path d="M17 9v6m-2-2 2 2 2-2" />
    </svg>
  );
}
