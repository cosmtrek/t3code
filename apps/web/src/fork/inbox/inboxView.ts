import type {
  ConversationKind,
  InboxChannelSummary,
  InboxConversation,
  InboxDelegation,
  InboxMessage,
  Mention,
} from "../types";
import type { MarkdownExtensions } from "../../markdown/wordsHast";
import type { ForkThreadStatus } from "../threadStatus";
import { formatSince, formatSpan } from "../presentation";

export type InboxFilter = "all" | "dm" | "groups" | "topics";

export const INBOX_FILTERS: ReadonlyArray<{ readonly id: InboxFilter; readonly label: string }> = [
  { id: "all", label: "All conversations" },
  { id: "dm", label: "DMs" },
  { id: "groups", label: "Groups" },
  { id: "topics", label: "Topic groups" },
];

const FILTER_NOUNS: Readonly<Record<InboxFilter, string>> = {
  all: "conversations",
  dm: "DMs",
  groups: "groups",
  topics: "topic groups",
};

/** "No conversations", or "No DMs" when a filter is what empties the list. */
export function emptyListTitle(
  filter: InboxFilter,
  options?: { readonly hasSearch?: boolean; readonly onlyOpenFollowUp?: boolean },
): string {
  if (options?.hasSearch) return "No matching conversations";
  if (options?.onlyOpenFollowUp) {
    return filter === "all"
      ? "No conversations with open follow-ups"
      : `No ${FILTER_NOUNS[filter]} with open follow-ups`;
  }
  return `No ${FILTER_NOUNS[filter]}`;
}

const CONVERSATION_KIND_LABELS: Readonly<Record<ConversationKind, string>> = {
  dm: "DM",
  group: "Group",
  topic_group: "Topic group",
};

/** Compact header subtitle: `Channel · Kind`, plus `Environment` when more than one is connected. */
export function conversationContextLabel(
  channelName: string,
  kind: ConversationKind,
  environmentLabel?: string | null,
): string {
  const base = `${channelName} · ${CONVERSATION_KIND_LABELS[kind]}`;
  return environmentLabel ? `${base} · ${environmentLabel}` : base;
}

/** Local case-insensitive match against conversation title, last message preview, or unsent draft. */
export function matchesSearch(
  conversation: Pick<InboxConversation, "kind" | "name" | "lastMessage">,
  query: string,
  draft?: string | null,
): boolean {
  const needle = query.trim().toLowerCase();
  if (needle.length === 0) return true;
  if (nameOrUnknown(conversation.name).toLowerCase().includes(needle)) return true;
  if (lastMessageLine(conversation).toLowerCase().includes(needle)) return true;
  return draft ? draft.toLowerCase().includes(needle) : false;
}

/** "3 items from the adapter could not be read." */
export function skippedNotice(skipped: number): string | null {
  if (skipped === 0) return null;
  return `${skipped} ${skipped === 1 ? "item" : "items"} from the adapter could not be read.`;
}

const FILTER_KINDS: Readonly<Record<Exclude<InboxFilter, "all">, ConversationKind>> = {
  dm: "dm",
  groups: "group",
  topics: "topic_group",
};

export const matchesFilter = (filter: InboxFilter, kind: ConversationKind | undefined) =>
  filter === "all" || kind === FILTER_KINDS[filter];

const attentionThreadStatuses = ["approval", "input", "request", "limited", "failed"] as const;

export const NEEDS_YOU_STATUSES: ReadonlySet<ForkThreadStatus> = new Set([
  ...attentionThreadStatuses,
  "action",
]);

/** The one word a follow-up's marker on its message says. */
export type FollowUpMarkerState =
  | "working"
  | "ready"
  | "replied"
  | "done"
  | "delegated"
  | (typeof attentionThreadStatuses)[number];

export type OpenFollowUpState = Exclude<FollowUpMarkerState, "done">;

const OPEN_FOLLOW_UP_PRIORITY: Readonly<Record<OpenFollowUpState, number>> = {
  approval: 0,
  input: 1,
  failed: 2,
  limited: 3,
  request: 4,
  working: 5,
  replied: 6,
  ready: 7,
  delegated: 8,
};

export function mostPressingFollowUpState(
  states: ReadonlyArray<OpenFollowUpState>,
): OpenFollowUpState | null {
  let best: OpenFollowUpState | null = null;
  for (const state of states) {
    if (best === null || OPEN_FOLLOW_UP_PRIORITY[state] < OPEN_FOLLOW_UP_PRIORITY[best]) {
      best = state;
    }
  }
  return best;
}

export function followUpMarkerState(
  delegation: Pick<
    InboxDelegation,
    "thread" | "handler" | "handlerStatus" | "awaitingApproval" | "lastSentAt" | "settledAt"
  >,
  status: ForkThreadStatus | null,
): FollowUpMarkerState {
  if (delegation.settledAt !== null) return "done";
  if (delegation.handler) {
    if (delegation.awaitingApproval === true) return "approval";
    if (delegation.lastSentAt !== null) return "replied";
    if (delegation.handlerStatus === "done") return "ready";
    return delegation.handlerStatus === "waiting" ? "delegated" : "working";
  }
  const live = delegation.thread?.detachedAt === null && delegation.thread.status !== "deleted";
  if (live) {
    const normalized = status === "action" ? "input" : status;
    const attention = attentionThreadStatuses.find((candidate) => candidate === normalized);
    if (attention) return attention;
    if (status === "working" || status === "preparing") return "working";
  }
  if (delegation.lastSentAt !== null) return "replied";
  if (live && delegation.thread.runCompletedAt !== null) return "ready";
  return "delegated";
}

/** Splits a conversation's follow-ups into open and done, preserving server order. */
export function partitionFollowUps(delegations: ReadonlyArray<InboxDelegation>): {
  readonly open: ReadonlyArray<InboxDelegation>;
  readonly done: ReadonlyArray<InboxDelegation>;
} {
  const open: InboxDelegation[] = [];
  const done: InboxDelegation[] = [];
  for (const delegation of delegations) {
    if (delegation.settledAt === null) open.push(delegation);
    else done.push(delegation);
  }
  return { open, done };
}

export function isFollowUpWaitingOnUser(
  state: FollowUpMarkerState | null | undefined,
): state is "approval" | "input" {
  return state === "approval" || state === "input";
}

export function needsYou(
  conversation: Pick<InboxConversation, "kind" | "unread" | "mentioned" | "muted">,
  followUpState?: FollowUpMarkerState | null,
): boolean {
  return (
    (conversation.kind === "dm" && conversation.unread && conversation.muted !== true) ||
    conversation.mentioned ||
    isFollowUpWaitingOnUser(followUpState)
  );
}

const QUOTE_CHARS = 40;

/** `Sam: Who owns the retry…`, cut at 40 characters. */
export function quoteOf(author: string | null, text: string): string {
  const chars = Array.from(text.replace(/\s+/g, " ").trim());
  const head =
    chars.length > QUOTE_CHARS ? `${chars.slice(0, QUOTE_CHARS).join("")}…` : chars.join("");
  return author === null ? head : `${nameOrUnknown(author)}: ${head}`;
}

/**
 * The message as a quote: who wrote it and how it starts. A forward's text is the forwarded
 * chat with its own speakers, so the rich summary names the message better.
 */
export const quoteOfMessage = (message: InboxMessage) =>
  quoteOf(message.author.name, gistOf(message));

/** The text without the `@name` that `withMention` put in front. */
export function withoutMention(text: string, name: string) {
  const mention = `@${name}`;
  if (!text.startsWith(mention)) return text;
  const rest = text.slice(mention.length);
  if (rest.length === 0) return rest;
  return rest.startsWith(" ") ? rest.slice(1) : text;
}

export interface QuoteImage {
  readonly messageId: string;
  readonly key: string;
  readonly name: string;
}

export interface ConversationRow {
  readonly message: InboxMessage;
  /** What the message answers, as the chat app shows it above the message. */
  readonly quote: string | null;
  /** The image the answered message carries, when that message is loaded, to preview from the quote. */
  readonly quoteImage: QuoteImage | null;
  /** The delegations that start at this message. */
  readonly delegations: ReadonlyArray<InboxDelegation>;
  /** The replies the chat app keeps inside this message's thread, off the timeline. */
  readonly thread: ReadonlyArray<ConversationRow>;
}

/**
 * A conversation as its chat app shows it: the timeline, a reply quoting what it answers, and
 * under a message the replies kept inside its thread. The adapter names the answered message; one
 * older than what was loaded is quoted from that, and a thread reply whose root is not loaded
 * stays on the timeline.
 */
export function conversationRows(
  messages: ReadonlyArray<InboxMessage>,
  delegations: ReadonlyArray<InboxDelegation>,
): ReadonlyArray<ConversationRow> {
  const byId = new Map(messages.map((message) => [message.id, message] as const));
  const byAnchor = new Map<string, InboxDelegation[]>();
  for (const delegation of delegations) {
    const list = byAnchor.get(delegation.anchorMessageId) ?? [];
    list.push(delegation);
    byAnchor.set(delegation.anchorMessageId, list);
  }
  const timeline: ConversationRow[] = [];
  const threads = new Map<string, ConversationRow[]>();
  for (const message of messages) {
    const replyTo = message.replyTo ?? null;
    const loaded = replyTo === null ? undefined : byId.get(replyTo.id);
    const quote =
      replyTo === null
        ? null
        : loaded
          ? quoteOfMessage(loaded)
          : replyTo.preview !== null
            ? quoteOf(replyTo.authorName, replyTo.preview)
            : "An earlier message";
    const image = loaded?.attachments.find((attachment) => attachment.kind === "image");
    const quoteImage =
      loaded && image ? { messageId: loaded.id, key: image.key, name: image.name } : null;
    const row = {
      message,
      quote,
      quoteImage,
      delegations: byAnchor.get(message.id) ?? [],
      thread: [],
    };
    const rootId = message.inThread === true ? (message.rootId ?? null) : null;
    if (rootId === null || !byId.has(rootId)) timeline.push(row);
    else threads.set(rootId, [...(threads.get(rootId) ?? []), row]);
  }
  return timeline.map((row) => ({ ...row, thread: threads.get(row.message.id) ?? [] }));
}

/**
 * Merges thread replies loaded on demand with any replies already on the conversation timeline,
 * dropping the root message itself and keeping each reply once in chronological order.
 */
export function mergeThreadReplies(
  rootId: string,
  loaded: ReadonlyArray<ConversationRow>,
  fetched: ReadonlyArray<InboxMessage> | null,
  delegations: ReadonlyArray<InboxDelegation>,
  timelineMessages: ReadonlyArray<InboxMessage>,
): ReadonlyArray<ConversationRow> {
  if (fetched === null) return loaded;
  const byId = new Map<string, InboxMessage>();
  for (const message of timelineMessages) byId.set(message.id, message);
  const repliesById = new Map<string, InboxMessage>();
  for (const message of fetched) {
    byId.set(message.id, message);
    if (message.id !== rootId) repliesById.set(message.id, message);
  }
  for (const row of loaded) {
    byId.set(row.message.id, row.message);
    if (row.message.id !== rootId) repliesById.set(row.message.id, row.message);
  }
  const byAnchor = new Map<string, InboxDelegation[]>();
  for (const delegation of delegations) {
    const list = byAnchor.get(delegation.anchorMessageId) ?? [];
    list.push(delegation);
    byAnchor.set(delegation.anchorMessageId, list);
  }
  const ordered = [...repliesById.values()].toSorted(
    (left, right) => Date.parse(left.createdAt) - Date.parse(right.createdAt),
  );
  return ordered.map((message) => {
    const replyTo = message.replyTo ?? null;
    const answered = replyTo === null ? undefined : byId.get(replyTo.id);
    const quote =
      replyTo === null
        ? null
        : answered
          ? quoteOfMessage(answered)
          : replyTo.preview !== null
            ? quoteOf(replyTo.authorName, replyTo.preview)
            : "An earlier message";
    const image = answered?.attachments.find((attachment) => attachment.kind === "image");
    const quoteImage =
      answered && image ? { messageId: answered.id, key: image.key, name: image.name } : null;
    return {
      message,
      quote,
      quoteImage,
      delegations: byAnchor.get(message.id) ?? [],
      thread: [],
    };
  });
}

/** A topic group's topic: its post, or only its replies when the post is older than the pages read. */
export interface Topic {
  readonly id: string;
  readonly post: ConversationRow | null;
  /** The post as the replies quote it, for a topic whose post is not loaded. */
  readonly heading: { readonly author: string | null; readonly text: string | null } | null;
  readonly replies: ReadonlyArray<ConversationRow>;
}

const latestActivity = (topic: Topic) =>
  Math.max(
    ...(topic.post === null ? [] : [Date.parse(topic.post.message.createdAt)]),
    ...topic.replies.map((reply) => Date.parse(reply.message.createdAt)),
  );

/**
 * A topic group as its chat app lists it: one card per topic, the one with the newest activity
 * last. Replies whose post was not loaded still share one card.
 */
export function topicsOf(rows: ReadonlyArray<ConversationRow>): ReadonlyArray<Topic> {
  const topics: Topic[] = [];
  const orphans = new Map<string, ConversationRow[]>();
  for (const row of rows) {
    const rootId = row.message.inThread === true ? (row.message.rootId ?? null) : null;
    if (rootId === null) {
      topics.push({ id: row.message.id, post: row, heading: null, replies: row.thread });
    } else {
      orphans.set(rootId, [...(orphans.get(rootId) ?? []), row]);
    }
  }
  for (const [id, replies] of orphans) {
    const replyTo = replies[0]!.message.replyTo;
    const heading =
      replyTo?.id === id ? { author: replyTo.authorName, text: replyTo.preview } : null;
    topics.push({ id, post: null, heading, replies });
  }
  return topics.toSorted((left, right) => latestActivity(left) - latestActivity(right));
}

function attachmentLabel(message: InboxMessage): string {
  const file = message.attachments[0];
  if (file === undefined) return "";
  return file.kind === "image" ? "[Image]" : `[File] ${file.name}`;
}

/** What a message says in one line: its summary, its text, or the file it carries. */
export const gistOf = (message: InboxMessage) =>
  (message.richSummary || plainTextOf(message) || attachmentLabel(message))
    .replace(/\s+/g, " ")
    .trim();

function plainTextOf(message: InboxMessage): string {
  const text = message.text.trim();
  return message.format === "markdown" || looksLikeMarkdown(text) ? markdownWords(text) : text;
}

const TABLE_RULE = /^\s*\|?\s*:?-{3,}:?\s*(?:\|\s*:?-{3,}:?\s*)*\|?\s*$/;
const THEMATIC_BREAK = /^\s*(?:[-*_]\s*){3,}$/;

/** Markdown as the words it shows, for a one-line preview where its syntax would read as noise. */
function markdownWords(text: string): string {
  return text
    .split("\n")
    .filter((line) => !FENCE.test(line) && !TABLE_RULE.test(line) && !THEMATIC_BREAK.test(line))
    .map((line) =>
      line
        // A heading runs into the next line in one line, so it ends like a label.
        .replace(/^\s*#{1,6}\s+(.*?)\s*$/, (_, title: string) =>
          /[:.?!]$/.test(title) ? title : `${title}:`,
        )
        .replace(/^\s*(?:>\s?)+/, "")
        .replace(/^\s*(?:[-*+]|\d{1,9}[.)])\s+(?:\[[ xX]\]\s+)?/, "")
        .replace(/^\s*\|(.*)\|\s*$/, (_, cells: string) => cells.split("|").join(" ")),
    )
    .join("\n")
    .replace(/!?\[([^\]\n]*)\]\([^)\n]*\)/g, "$1")
    .replace(/(`+)([^`\n]+?)\1/g, "$2")
    .replace(/(\*\*|__)(?=\S)([^\n]+?)\1/g, "$2")
    .replace(/~~(?=\S)([^\n]+?)~~/g, "$1")
    .trim();
}

/**
 * Where a delegation of this message starts. A reply thread is delegated from its root, so every
 * message in it delegates the same thing; a range starts at the message itself.
 */
export const anchorOf = (message: InboxMessage, scope: "chain" | "range") =>
  scope === "chain" ? (message.rootId ?? message.id) : message.id;

/** A DM has no reply threads to speak of; a group's message usually starts or joins one. */
export const defaultScope = (kind: ConversationKind) => (kind === "dm" ? "range" : "chain");

export interface ConversationPage {
  readonly messages: ReadonlyArray<InboxMessage>;
  readonly nextCursor: string | null;
}

/** Everything shown when the reader last loaded earlier messages, oldest first. */
export type OlderPages = ConversationPage;

/**
 * The newest page, read again on every change, below what the reader loaded before. A new
 * message pushes the newest page's oldest one out of it, so the earlier list keeps that message
 * for as long as the two still overlap. Once they no longer do, more arrived than a page holds:
 * the earlier messages are dropped rather than shown across a gap.
 */
export function mergeConversationPages(
  newest: ConversationPage,
  older: OlderPages | null,
): ConversationPage & { readonly older: OlderPages | null } {
  const seen = new Set(newest.messages.map((message) => message.id));
  const start = newest.messages[0];
  if (
    older === null ||
    start === undefined ||
    !older.messages.some((message) => seen.has(message.id))
  ) {
    return { ...newest, older: null };
  }
  const startAt = Date.parse(start.createdAt);
  // A message gone from inside the newest page's span was deleted, not pushed out.
  const earlier = older.messages.filter(
    (message) => !seen.has(message.id) && Date.parse(message.createdAt) <= startAt,
  );
  return {
    messages: [...earlier, ...newest.messages],
    nextCursor: older.nextCursor,
    older,
  };
}

/** `useNowMinute` gives UTC "YYYY-MM-DDTHH:mm" with no zone, which Date.parse reads as local. */
export const minuteToMs = (minute: string) => Date.parse(`${minute}:00Z`);

/** How long ago, worked out here so an unchanged list answers a read with a 304. */
export const agoLabel = (at: string, now: number) =>
  formatSpan(Math.max(0, now - Date.parse(at)) || 0);

/** Adapters may send an empty name. */
export const nameOrUnknown = (name: string) => (name.trim().length > 0 ? name.trim() : "Unknown");

/** The row's second line: the last message, with its author unless it is the DM's other person. */
export function lastMessageLine(conversation: Pick<InboxConversation, "kind" | "lastMessage">) {
  const last = conversation.lastMessage;
  if (last === null) return "";
  if (last.author.isSelf) return `You: ${last.preview}`;
  const author = last.author.name.trim();
  return conversation.kind === "dm" || author.length === 0
    ? last.preview
    : `${author}: ${last.preview}`;
}

export interface ChannelBanner {
  readonly tone: "warning" | "error";
  readonly text: string;
}

/** The health strip above the list; null hides it (online). */
export function channelBanner(
  channel: Pick<InboxChannelSummary, "status" | "statusSince" | "error">,
  now = Date.now(),
): ChannelBanner | null {
  const span = formatSpan(now - Date.parse(channel.statusSince));
  switch (channel.status) {
    case "online":
      return null;
    case "unreachable":
      return {
        tone: "warning",
        text: `Unreachable ${span === "now" ? "just now" : `for ${span}`} · showing last read · sending off`,
      };
    case "collector_stopped":
      return {
        tone: "warning",
        text: `Collector stopped ${formatSince(channel.statusSince, now)} · new messages paused`,
      };
    case "needs_login":
      return { tone: "error", text: "Signed out · sign in through the adapter to send" };
    case "token_missing":
    case "unauthorized":
    case "incompatible":
    case "disabled":
      return { tone: "error", text: channel.error ?? "This channel cannot be read" };
  }
}

// Headings, lists, quotes, fences, tables, inline code, bold, and links: what people paste from an agent.
const MARKDOWN_SYNTAX =
  /^(?:#{1,6}\s+\S|\s*```|\s*(?:[-*+]|\d+[.)])\s+\S|>\s|\|.*\|\s*$)|`[^`\n]+`|\*\*[^*\n]+\*\*|\[[^\]\n]+\]\(https?:\/\//mu;

/** Plain text a person wrote in Markdown, which the chat app sends as text. */
export const looksLikeMarkdown = (text: string) => MARKDOWN_SYNTAX.test(text);

const LIST_MARKER = /^([ \t]*)([-*+]|\d{1,9}[.)]|[a-z][.)]|[ivx]{2,4}[.)])([ \t]+)(?=\S)/;
const NESTED_MARKER = /^[ \t]+(?:[-*+]|\d{1,9}[.)]|[a-z][.)]|[ivx]{2,4}[.)])[ \t]+\S/m;
const FENCE = /^[ \t]*(`{3,}|~{3,})/;
const ROMAN: Readonly<Record<string, number>> = { i: 1, v: 5, x: 10 };

const columns = (whitespace: string) =>
  [...whitespace].reduce(
    (column, char) => (char === "\t" ? column + 4 - (column % 4) : column + 1),
    0,
  );

function romanValue(numeral: string): number {
  let total = 0;
  for (let index = 0; index < numeral.length; index++) {
    const value = ROMAN[numeral[index]!]!;
    const next = ROMAN[numeral[index + 1] ?? ""] ?? 0;
    total += value < next ? -value : value;
  }
  return total;
}

/** A lettered or roman marker as the Markdown number that starts its list the same way. */
function orderedMarker(marker: string, firstInList: boolean): string {
  const label = marker.slice(0, -1);
  const delimiter = marker.slice(-1);
  if (!/^[a-z]/.test(label)) return marker;
  const value =
    label.length > 1 || (label === "i" && firstInList)
      ? romanValue(label)
      : label.charCodeAt(0) - 96;
  return `${value}${delimiter}`;
}

/**
 * Chat apps write a nested list the way they show it: `a.`/`i.` sub-markers, or indented two
 * spaces under `1. `. CommonMark needs a number and the parent's content column, or the sub-items
 * run into the parent's text or come out as top-level items. This rewrites only nested items.
 */
export function nestChatListMarkdown(markdown: string): string {
  if (!NESTED_MARKER.test(markdown)) return markdown;
  const open: Array<{ marker: number; content: number; normalized: number }> = [];
  let fence: string | null = null;
  let afterBlank = false;
  return markdown
    .split("\n")
    .map((line) => {
      const fenceMatch = FENCE.exec(line);
      if (fence !== null) {
        if (fenceMatch?.[1]?.startsWith(fence)) fence = null;
        return line;
      }
      if (fenceMatch) fence = fenceMatch[1]!;
      if (line.trim() === "") {
        afterBlank = true;
        return line;
      }
      const leading = /^[ \t]*/.exec(line)![0];
      const indent = columns(leading);
      const item = fenceMatch ? null : LIST_MARKER.exec(line);
      const blankBefore = afterBlank;
      afterBlank = false;
      if (!item) {
        if (blankBefore) while (open.length > 0 && indent < open.at(-1)!.content) open.pop();
        const parent = open.at(-1);
        if (!parent || indent < parent.content) return line;
        return " ".repeat(parent.normalized + indent - parent.content) + line.slice(leading.length);
      }
      let firstInList = true;
      while (open.length > 0 && indent <= open.at(-1)!.marker) {
        if (open.pop()!.marker === indent) firstInList = false;
      }
      const parent = open.at(-1);
      const marker = item[2]!;
      const lettered = /^[a-z]/.test(marker);
      if (!parent && lettered) return line;
      // Five or more spaces after a marker start indented code, so the text begins after one.
      const gap = columns(item[3]!);
      const spacing = gap > 4 ? 1 : gap;
      const normalizedMarker = orderedMarker(marker, firstInList);
      const normalizedIndent = parent
        ? parent.normalized + Math.max(0, indent - parent.content)
        : indent;
      open.push({
        marker: indent,
        content: indent + marker.length + spacing,
        normalized: normalizedIndent + normalizedMarker.length + 1,
      });
      if (!parent) return line;
      return `${" ".repeat(normalizedIndent)}${normalizedMarker} ${line.slice(item[0].length)}`;
    })
    .join("\n");
}

// Without the adapter's mentions, a name runs to the next space or punctuation, as the chat app ends it.
const GUESSED_MENTION = /(?<![A-Za-z0-9_.+-])@[^\s@,，.。:：;；!！?？()（）[\]【】"“”'‘’]+/gu;

export interface TextPart {
  readonly text: string;
  /** Set on an `@name`: whether it names the signed-in account. */
  readonly mention: { readonly self: boolean } | null;
}

/** Splits text into plain runs and `@name` mentions, by the adapter's list when it sent one. */
export function mentionParts(
  text: string,
  mentions?: ReadonlyArray<{ readonly name: string; readonly isSelf: boolean }> | null,
): ReadonlyArray<TextPart> {
  const known = (mentions ?? []).filter((mention) => mention.name.length > 0);
  const self = new Set(
    known.filter((mention) => mention.isSelf).map((mention) => `@${mention.name}`),
  );
  const pattern =
    mentions == null
      ? GUESSED_MENTION
      : known.length === 0
        ? null
        : new RegExp(
            // Longest first, so `@Zhang Sanfeng` is not taken by `@Zhang San`.
            known
              .map((mention) => `@${mention.name}`)
              .toSorted((left, right) => right.length - left.length)
              .map((name) => name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
              .join("|"),
            "gu",
          );
  if (pattern === null) return [{ text, mention: null }];
  const parts: Array<TextPart> = [];
  let last = 0;
  for (const match of text.matchAll(pattern)) {
    if (match.index > last) parts.push({ text: text.slice(last, match.index), mention: null });
    parts.push({ text: match[0], mention: { self: self.has(match[0]) } });
    last = match.index + match[0].length;
  }
  if (last < text.length) parts.push({ text: text.slice(last), mention: null });
  return parts;
}

const mentionMarkdown = new Map<string, MarkdownExtensions>();

/** One extension object per set of names, so messages that share it share a parse cache. */
export function mentionMarkdownExtensions(
  mentions?: ReadonlyArray<{ readonly name: string; readonly isSelf: boolean }> | null,
): MarkdownExtensions {
  const key = mentions == null ? "" : JSON.stringify(mentions.map((m) => [m.name, m.isSelf]));
  let extensions = mentionMarkdown.get(key);
  if (extensions === undefined) {
    extensions = { mentions: (text) => mentionParts(text, mentions) };
    mentionMarkdown.set(key, extensions);
  }
  return extensions;
}

/** Who a reply can mention: everyone else who wrote, except a name two people share. */
const MENTION_QUERY_MAX = 30;
const MENTION_SUGGESTIONS = 5;

/** The names that complete the `@…` being typed at the caret, and where that `@` is. */
export function mentionSuggestions(
  text: string,
  caret: number,
  people: ReadonlyArray<Mention>,
): { readonly start: number; readonly people: ReadonlyArray<Mention> } | null {
  const start = text.lastIndexOf("@", caret - 1);
  if (start === -1) return null;
  const query = text.slice(start + 1, caret).toLowerCase();
  if (query.includes("\n") || query.length > MENTION_QUERY_MAX) return null;
  const matches = people.filter(
    ({ name }) => name.length > query.length && name.toLowerCase().startsWith(query),
  );
  return matches.length === 0 ? null : { start, people: matches.slice(0, MENTION_SUGGESTIONS) };
}

/** A link as its site and first path segment; the full address is in the tooltip. */
export function shortLink(link: string): string {
  try {
    const url = new URL(link);
    const [first, ...rest] = url.pathname.split("/").filter((part) => part.length > 0);
    const host = url.host.replace(/^www\./, "");
    if (first === undefined) return host;
    return rest.length > 0 || url.search.length > 0 ? `${host}/${first}/…` : `${host}/${first}`;
  } catch {
    return link;
  }
}

/** One message of a forwarded chat; `card` holds the body of a card the adapter flattened. */
export interface ForwardEntry {
  readonly author: string;
  readonly time: string | null;
  readonly text: string;
  readonly card: string | null;
}

const FORWARD_SUMMARY = /^(?:合并转发|Forwarded)/;
/** `Name: text`, or `Name 16:30: text` when the adapter keeps each message's send time. */
const FORWARD_SPEAKER =
  /^([^\s:：][^:：\n]{0,39}?)(?:\s+((?:\d{1,4}[-/]\d{1,2}(?:[-/]\d{1,2})?\s+)?\d{1,2}:\d{2}(?::\d{2})?))?[:：](?!\/\/) ?(.*)$/;
const FORWARD_INDENT = /^[ \t　]{1,2}/;
const CARD_MARK = /^\[(?:卡片|Card)\]\s*/;
/** A card message's summary, as the adapter marks it. */
export const isCardSummary = (summary: string) => CARD_MARK.test(summary);
/** Feishu sends this in place of a card it cannot render through the API. */
const CARD_FALLBACK = "请升级至最新版本客户端，以查看内容";
/** Shorter repeats can be the card's own words, such as "OK OK". */
const MIN_REPEATED_PREVIEW = 8;

/**
 * A forward's text as the adapter flattens it: `Name: text` per message, with further lines
 * indented. Null when the summary is not a forward's or the text is not in that shape.
 */
export function forwardEntries(summary: string, text: string): ReadonlyArray<ForwardEntry> | null {
  if (!FORWARD_SUMMARY.test(summary)) return null;
  const entries: Array<{ author: string; time: string | null; lines: string[] }> = [];
  for (const line of text.trim().split("\n")) {
    const speaker = FORWARD_INDENT.test(line) ? null : FORWARD_SPEAKER.exec(line);
    if (speaker) {
      entries.push({ author: speaker[1]!.trim(), time: speaker[2] ?? null, lines: [speaker[3]!] });
    } else if (entries.length === 0) return null;
    else entries.at(-1)!.lines.push(line.replace(FORWARD_INDENT, ""));
  }
  if (entries.length === 0) return null;
  return entries.map(({ author, time, lines }) => {
    const body = lines.join("\n").trim();
    const card = CARD_MARK.exec(body);
    return card
      ? { author, time, text: "", card: cardText(body.slice(card[0].length)) }
      : { author, time, text: body, card: null };
  });
}

/**
 * A card's text without Feishu's upgrade notice, and without the preview line the adapter
 * appends, which repeats how the card starts.
 */
export function cardText(text: string): string {
  const body = text.replaceAll(CARD_FALLBACK, "").trim();
  const kept: number[] = [];
  for (let index = 0; index < body.length; index += 1) {
    if (!/\s/.test(body[index]!)) kept.push(index);
  }
  const compact = kept.map((index) => body[index]).join("");
  for (let size = Math.floor(compact.length / 2); size >= MIN_REPEATED_PREVIEW; size -= 1) {
    if (compact.endsWith(compact.slice(0, size))) {
      return body.slice(0, kept[compact.length - size]).trimEnd();
    }
  }
  return body;
}
