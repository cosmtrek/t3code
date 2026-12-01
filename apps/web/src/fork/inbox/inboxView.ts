import type {
  ConversationKind,
  InboxChannelSummary,
  InboxConversation,
  InboxDelegation,
  InboxMessage,
  Mention,
} from "../types";
import type { MarkdownExtensions } from "../../markdown/wordsHast";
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
export const emptyListTitle = (filter: InboxFilter) => `No ${FILTER_NOUNS[filter]}`;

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

type DelegationAttention = Pick<InboxDelegation, "agentUnseen" | "hasDraft" | "thread" | "handler">;
const NO_THREADS: ReadonlySet<string> = new Set();

/**
 * A delegation that waits on the user: a result they have not seen, a draft, or its thread
 * blocked on them (`blockedThreadIds`: input, an approval, or a guest's request).
 */
export const followUpNeedsYou = (
  delegation: DelegationAttention,
  blockedThreadIds: ReadonlySet<string> = NO_THREADS,
) =>
  delegation.hasDraft ||
  (!delegation.handler &&
    (delegation.agentUnseen ||
      (delegation.thread !== null &&
        delegation.thread.detachedAt === null &&
        blockedThreadIds.has(delegation.thread.threadId))));

/** The one word a follow-up's marker on its message says. */
export type FollowUpMarkerState = "needs-you" | "working" | "done" | "delegated";

export function botFollowUpWorkState(
  delegation: Pick<InboxDelegation, "handlerStatus" | "settledAt">,
): Exclude<FollowUpMarkerState, "needs-you"> {
  if (delegation.settledAt !== null || delegation.handlerStatus === "done") return "done";
  return delegation.handlerStatus === "waiting" ? "delegated" : "working";
}

/**
 * Folds a follow-up into the marker's word. `threadBlocked` and `threadWorking` are its live
 * thread's sidebar status: blocked on the user, or running.
 */
export function followUpMarkerState(
  delegation: Pick<
    InboxDelegation,
    "agentUnseen" | "hasDraft" | "thread" | "handler" | "handlerStatus" | "lastSentAt" | "settledAt"
  >,
  thread: { readonly blocked: boolean; readonly working: boolean },
): FollowUpMarkerState {
  if (delegation.settledAt !== null) return "done";
  if (delegation.hasDraft) return "needs-you";
  if (delegation.handler) return botFollowUpWorkState(delegation);
  const live = delegation.thread !== null && delegation.thread.detachedAt === null;
  if (delegation.agentUnseen || (live && thread.blocked)) return "needs-you";
  if (live && thread.working) return "working";
  return delegation.lastSentAt !== null ? "done" : "delegated";
}

/** The follow-up a conversation shows: one that needs you, else the newest open one. */
export function topFollowUp(
  delegations: ReadonlyArray<InboxDelegation>,
  blockedThreadIds: ReadonlySet<string> = NO_THREADS,
): InboxDelegation | undefined {
  const open = delegations.filter((delegation) => delegation.settledAt === null);
  return open.find((delegation) => followUpNeedsYou(delegation, blockedThreadIds)) ?? open[0];
}

/**
 * The delegation to show beside a conversation when selecting it on a wide layout:
 * the one the user last left open for this conversation (if still present), else
 * an open follow-up that waits on them.
 */
export function delegationForConversationSelect(
  delegations: ReadonlyArray<InboxDelegation>,
  conversationId: string,
  rememberedDelegationId: string | undefined,
  blockedThreadIds: ReadonlySet<string> = NO_THREADS,
): InboxDelegation | null {
  if (rememberedDelegationId !== undefined) {
    const remembered = delegations.find(
      (candidate) =>
        candidate.id === rememberedDelegationId && candidate.conversationId === conversationId,
    );
    if (remembered) return remembered;
  }
  return (
    delegations.find(
      (candidate) =>
        candidate.conversationId === conversationId &&
        candidate.settledAt === null &&
        followUpNeedsYou(candidate, blockedThreadIds),
    ) ?? null
  );
}

/**
 * The list puts what waits on you on top: an unmuted unread DM, a mention of you, or a delegation
 * that waits on you. Everything else follows in the chat app's order.
 */
export function needsYou(
  conversation: Pick<InboxConversation, "kind" | "unread" | "mentioned" | "muted">,
  openDelegations: ReadonlyArray<DelegationAttention>,
  blockedThreadIds: ReadonlySet<string> = NO_THREADS,
): boolean {
  return (
    (conversation.kind === "dm" && conversation.unread && conversation.muted !== true) ||
    conversation.mentioned ||
    openDelegations.some((delegation) => followUpNeedsYou(delegation, blockedThreadIds))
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

export type ReplyMode = "quote" | "thread";

/**
 * How the chat app lets a message be answered: quoted on the timeline, inside its reply thread, or
 * either. Null when the adapter cannot be told, so it places the reply itself.
 */
export function replyModes(
  kind: ConversationKind,
  message: InboxMessage,
  canChoose: boolean,
): ReadonlyArray<ReplyMode> | null {
  if (!canChoose) return null;
  if (kind === "dm") return ["quote"];
  if (kind === "topic_group" || message.inThread === true) return ["thread"];
  return ["quote", "thread"];
}

/** A draft answers back in the thread its message already has, and otherwise quotes it. */
export function draftReplyMode(
  modes: ReadonlyArray<ReplyMode>,
  anchor: InboxMessage,
  messages: ReadonlyArray<InboxMessage>,
): ReplyMode {
  if (modes.length === 1) return modes[0]!;
  const threaded = messages.some(
    (message) => message.inThread === true && message.rootId === anchor.id,
  );
  return threaded ? "thread" : "quote";
}

/** The text with `@name` in front, unless it already mentions them. */
export const withMention = (text: string, name: string) =>
  text.includes(`@${name}`) ? text : `@${name} ${text}`;

/** The text without the `@name` that `withMention` put in front. */
export function withoutMention(text: string, name: string) {
  const mention = `@${name}`;
  if (!text.startsWith(mention)) return text;
  const rest = text.slice(mention.length);
  if (rest.length === 0) return rest;
  return rest.startsWith(" ") ? rest.slice(1) : text;
}

export interface ConversationRow {
  readonly message: InboxMessage;
  /** What the message answers, as the chat app shows it above the message. */
  readonly quote: string | null;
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
    const row = { message, quote, delegations: byAnchor.get(message.id) ?? [], thread: [] };
    const rootId = message.inThread === true ? (message.rootId ?? null) : null;
    if (rootId === null || !byId.has(rootId)) timeline.push(row);
    else threads.set(rootId, [...(threads.get(rootId) ?? []), row]);
  }
  return timeline.map((row) => ({ ...row, thread: threads.get(row.message.id) ?? [] }));
}

/** A topic group's topic: its post, or only its replies when the post is older than the pages read. */
export interface Topic {
  readonly id: string;
  readonly post: ConversationRow | null;
  /** The post as the replies quote it, for a topic whose post is not loaded. */
  readonly heading: string | null;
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
    const first = replies[0]!;
    const heading = first.message.replyTo?.id === id ? first.quote : null;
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
export function markdownWords(text: string): string {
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

/** Pages loaded above the newest one; `joinId` is the newest page's oldest message then. */
export interface OlderPages extends ConversationPage {
  readonly joinId: string;
}

/**
 * The newest page, read again on every change, below the older pages the reader loaded. Once
 * the newest page no longer holds the message the older ones were loaded above, more arrived
 * than a page holds: the older ones are dropped rather than shown across a gap.
 */
export function mergeConversationPages(
  newest: ConversationPage,
  older: OlderPages | null,
): ConversationPage & { readonly older: OlderPages | null } {
  if (older === null || !newest.messages.some((message) => message.id === older.joinId)) {
    return { ...newest, older: null };
  }
  const seen = new Set(newest.messages.map((message) => message.id));
  return {
    messages: [...older.messages.filter((message) => !seen.has(message.id)), ...newest.messages],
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
export function mentionablePeople(messages: ReadonlyArray<InboxMessage>): ReadonlyArray<Mention> {
  const names = new Map<string, string>();
  for (const { author } of messages) {
    if (!author.isSelf && author.name.trim().length > 0) names.set(author.id, author.name);
  }
  const people = [...names].map(([userId, name]) => ({ userId, name }));
  return people.filter(
    (person) => people.filter((other) => other.name === person.name).length === 1,
  );
}

/** Who the text mentions: at each `@`, the longest name that follows it. */
export function mentionsIn(text: string, people: ReadonlyArray<Mention>): ReadonlyArray<Mention> {
  const longestFirst = people.toSorted((left, right) => right.name.length - left.name.length);
  const found = new Map<string, Mention>();
  for (let at = text.indexOf("@"); at !== -1; at = text.indexOf("@", at + 1)) {
    const person = longestFirst.find((candidate) => text.startsWith(candidate.name, at + 1));
    if (person) found.set(person.userId, person);
  }
  return [...found.values()];
}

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

/** The messages as plain text, for pasting into another tool. */
export function messagesAsText(
  conversationName: string,
  messages: ReadonlyArray<InboxMessage>,
): string {
  const lines = [`# ${nameOrUnknown(conversationName)}`, ""];
  for (const message of messages) {
    lines.push(`${nameOrUnknown(message.author.name)} · ${message.createdAt}`);
    if (message.richSummary) lines.push(`[${message.richSummary}]`);
    if (message.text.trim()) lines.push(message.text.trim());
    for (const attachment of message.attachments)
      lines.push(`[${attachment.kind}: ${attachment.name}]`);
    lines.push("");
  }
  const openUrl = messages.find((message) => message.openUrl)?.openUrl;
  if (openUrl) lines.push(openUrl);
  return lines.join("\n").trim();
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

/** Preview line for a delegation under its conversation, dropping a redundant "Name: " prefix. */
export function delegationPreview(
  conversationName: string,
  preview: string | null,
  threadTitle: string | null,
): string {
  const raw = preview?.trim() || threadTitle?.trim() || "";
  if (raw.length === 0) return "Delegated messages";
  const prefix = `${nameOrUnknown(conversationName)}: `;
  if (raw.startsWith(prefix)) {
    const stripped = raw.slice(prefix.length).trim();
    if (stripped.length > 0) return stripped;
  }
  return raw;
}
