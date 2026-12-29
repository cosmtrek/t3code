export type ThreadOrigin =
  | {
      readonly kind: "bot";
      readonly botId: string;
      readonly botName: string;
      readonly routineId: number | null;
      readonly routineTitle: string | null;
      readonly itemId: number | null;
      readonly itemTitle: string | null;
    }
  | {
      readonly kind: "inbox";
      readonly channelId: string;
      readonly conversationId: string;
      readonly conversationName: string | null;
      readonly messageId: string;
    };

export interface ThreadOriginResponse {
  readonly origin: ThreadOrigin | null;
}

export function mayHaveForkThreadOrigin(threadId: string): boolean {
  return threadId.startsWith("fork-bot_") || threadId.startsWith("fork-inbox:");
}

export function formatThreadOriginLabel(
  origin: ThreadOrigin,
  currentThreadTitle?: string | null,
): string {
  const label = origin.kind === "bot" ? origin.botName : "Inbox";
  const context =
    origin.kind === "bot" ? (origin.routineTitle ?? origin.itemTitle) : origin.conversationName;
  const trimmedContext = context?.trim();
  const trimmedCurrent = currentThreadTitle?.trim();
  if (!trimmedContext || (trimmedCurrent && trimmedContext === trimmedCurrent)) return label;
  // Isolate each dynamic segment so mixed LTR/RTL names never reorder across the separator.
  return `\u2068${label}\u2069 · \u2068${trimmedContext}\u2069`;
}
