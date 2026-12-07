import type { Message } from "../channels/protocol.ts";

/**
 * Pure: whom the text names as `@name`, among people seen in the conversation; the longest name
 * wins, so `@Zhang Sanfeng` is not taken for `@Zhang San`.
 */
export function mentionsIn(
  text: string,
  messages: ReadonlyArray<Message>,
): ReadonlyArray<{ readonly userId: string; readonly name: string }> {
  const people = new Map<string, string>();
  for (const message of messages) {
    if (!message.author.isSelf) people.set(message.author.name, message.author.id);
    for (const mention of message.mentions ?? []) {
      if (!mention.isSelf && mention.userId !== "all") people.set(mention.name, mention.userId);
    }
  }
  let rest = text;
  const found: Array<{ readonly userId: string; readonly name: string }> = [];
  for (const [name, userId] of [...people].toSorted((a, b) => b[0].length - a[0].length)) {
    if (name === "" || !rest.includes(`@${name}`)) continue;
    found.push({ userId, name });
    rest = rest.replaceAll(`@${name}`, "");
  }
  return found;
}

/** Pure: the user's own messages after `at`, leaving out what bots sent as them. */
export const userWroteAfter = (
  messages: ReadonlyArray<Message>,
  at: string,
  sentByBots: ReadonlySet<string>,
) =>
  messages.some(
    (message) =>
      message.author.isSelf &&
      Date.parse(message.createdAt) > Date.parse(at) &&
      !sentByBots.has(message.id),
  );
