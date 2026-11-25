interface ReplyMessage {
  readonly id: string;
  readonly inThread?: boolean | null | undefined;
  readonly rootId?: string | null | undefined;
  readonly author: { readonly name: string; readonly isSelf: boolean };
}

type ConversationKind = "dm" | "group" | "topic_group";
export type ReplyMode = "quote" | "thread";

export function replyModes(
  kind: ConversationKind,
  message: Pick<ReplyMessage, "inThread">,
  canChoose: boolean,
): ReadonlyArray<ReplyMode> | null {
  if (!canChoose) return null;
  if (kind === "dm") return ["quote"];
  if (kind === "topic_group" || message.inThread === true) return ["thread"];
  return ["quote", "thread"];
}

/** A draft answers inside the thread its message already has, and otherwise quotes it. */
export function draftReplyMode(
  modes: ReadonlyArray<ReplyMode>,
  anchor: Pick<ReplyMessage, "id">,
  messages: ReadonlyArray<Pick<ReplyMessage, "inThread" | "rootId">>,
): ReplyMode {
  if (modes.length === 1) return modes[0]!;
  return messages.some((message) => message.inThread === true && message.rootId === anchor.id)
    ? "thread"
    : "quote";
}

export const withMention = (text: string, name: string) =>
  text.includes(`@${name}`) ? text : `@${name} ${text}`;

export function agentDraftReply<Message extends ReplyMessage>(
  text: string,
  kind: ConversationKind,
  anchor: Message | undefined,
  messages: ReadonlyArray<Message>,
  capabilities: ReadonlyArray<string>,
) {
  if (kind === "dm" || anchor === undefined) return { text, target: null };
  const modes = replyModes(kind, anchor, capabilities.includes("quotes"));
  const inThread = modes === null ? null : draftReplyMode(modes, anchor, messages) === "thread";
  const outgoing =
    inThread === false && capabilities.includes("mentions") && !anchor.author.isSelf
      ? withMention(text, anchor.author.name)
      : text;
  return { text: outgoing, target: { anchor, inThread } };
}

interface Mention {
  readonly userId: string;
  readonly name: string;
}

export function mentionablePeople(
  messages: ReadonlyArray<{
    readonly author: { readonly id: string; readonly name: string; readonly isSelf: boolean };
  }>,
): ReadonlyArray<Mention> {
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
