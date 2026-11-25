export function inboxToolHelp(command: string): string {
  return `Inbox delegation commands

${command} new
  Read messages that arrived after those given to this thread. Run this before a conclusion about the conversation.
  Say whether there are new messages and whether they affect the conclusion. Leave them for the user to follow up.
  Sending a reply uses the preview and approval workflow below.

${command} send --preview -
  Pass the full reply on stdin to preview the exact text, destination, and version without sending.
  When the user asks you to send, preview first. Use the preview text above its final instruction as the exact
  text of the provider question card (Claude AskUserQuestion or Codex request_user_input). Copy it word for word.
  Offer Send and settle, Send, and Don't send. Wait for the user's choice before running any send command.

${command} send --draft <version> [--settle]
  For Send and settle, send the previewed version with --settle. For Send, use the version without --settle.
  For Don't send, do nothing. If you cannot ask with a provider question tool, leave the reply unsent.
  If the reply changes, preview the revised text and ask again. When asked only to draft or revise a reply, write the reply itself in this conversation without a preamble.

${command} help
  Show these instructions.`;
}

export function inboxDraftPreview(input: {
  readonly conversation: string;
  readonly replyTo: string | null;
  readonly text: string;
  readonly version: string;
}): string {
  return `Conversation: ${input.conversation}
Reply to: ${input.replyTo ?? "None (new message in the conversation)"}
Version: ${input.version}

${input.text}

Use everything above this instruction as the complete text of the provider question card. Copy it word for word, then offer Send and settle, Send, and Don't send. Wait for approval before sending.`;
}
