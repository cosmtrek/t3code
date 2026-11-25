import { replaceThreadLinks } from "@t3tools/shared/threadLinks";

/** Markdown as plain text; `_` inside a word, as in `plugin_gw`, is not emphasis. */
export const plainPreview = (text: string) =>
  replaceThreadLinks(text.trim(), (_link, label) => label?.trim() || "Thread")
    .replace(/!?\[([^\]\n]*)\]\([^)\n]*\)/g, "$1")
    .replace(/(?<!\S)(?:(?:#{1,6}|>+|[-*]|\d+\.)[ \t]+)+/g, "")
    .replace(/[`*]|(?<![\p{L}\p{N}])_+|_+(?![\p{L}\p{N}])/gu, "")
    .trim();

/** Drops a short opening clause such as `最新进展：` when real content follows it. */
const withoutLeadIn = (text: string) =>
  text.trim().replace(/^(?![#>[])[^:：\r\n]{1,32}(?:：\s*|:[ \t]+)(?!\s*!\[)(?=\S)/u, "");

/** A bot list row's one-line preview; only the bot's own reports lose their opening clause. */
export const botMessagePreview = (
  message: { readonly role: string; readonly text: string } | null,
) => {
  if (message === null) return "No messages yet";
  if (message.role === "user") return `You: ${plainPreview(message.text)}`;
  return plainPreview(message.role === "bot" ? withoutLeadIn(message.text) : message.text);
};
