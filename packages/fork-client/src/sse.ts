import { isUiRevision, type ForkUiStateEvent } from "./ui.ts";

/** Splits an SSE byte stream into (event, data) frames. Keeps a partial frame between chunks. */
export function createSseParser(onFrame: (event: string, data: string) => void) {
  let buffer = "";
  // A CRLF split across chunks must not read as two line ends.
  let endedWithCr = false;
  return (input: string) => {
    const chunk = endedWithCr && input.startsWith("\n") ? input.slice(1) : input;
    endedWithCr = chunk.endsWith("\r");
    buffer += chunk.replace(/\r\n?/g, "\n");
    let boundary = buffer.indexOf("\n\n");
    while (boundary !== -1) {
      const frame = buffer.slice(0, boundary);
      buffer = buffer.slice(boundary + 2);
      let event = "message";
      const data: string[] = [];
      for (const line of frame.split("\n")) {
        if (line.startsWith(":")) continue;
        const colon = line.indexOf(":");
        const field = colon === -1 ? line : line.slice(0, colon);
        const value = colon === -1 ? "" : line.slice(colon + 1).replace(/^ /, "");
        if (field === "event") event = value;
        else if (field === "data") data.push(value);
      }
      if (data.length > 0 || event !== "message") onFrame(event, data.join("\n"));
      boundary = buffer.indexOf("\n\n");
    }
  };
}

export type BotScope = "chat" | "profile";

/** A frame of `/api/fork/inbox/events`; `reconnect` is the client's own, after a drop. */
export interface ForkEvent {
  readonly type: string;
  readonly channelId?: string;
  readonly conversationId?: string;
  readonly widgetId?: string;
  readonly scopeKind?: string;
  readonly scopeId?: string;
  readonly revision?: number;
  readonly updatedAt?: string;
  readonly botId?: string;
  readonly scope?: BotScope;
  /** A `bot-activity` event's line, its tool call if it is one, and the thread it came from. */
  readonly text?: string;
  readonly step?: unknown;
  readonly threadId?: string;
}

export function invalidatesInbox(event: ForkEvent, channelId: string, conversationId?: string) {
  return (
    event.type === "channels" ||
    (event.type === "inbox" &&
      event.channelId === channelId &&
      (conversationId === undefined ||
        event.conversationId === undefined ||
        event.conversationId === conversationId))
  );
}

export function invalidatesBot(event: ForkEvent, botId: string, scope: BotScope): boolean {
  return (
    event.type === "bots" &&
    event.botId === botId &&
    (event.scope === undefined || event.scope === scope)
  );
}

export function invalidatesForges(event: ForkEvent): boolean {
  return event.type === "forges" || event.type === "reconnect";
}

export function isForkUiEvent(event: ForkEvent): event is ForkUiStateEvent {
  return (
    event.type === "ui-state" &&
    typeof event.widgetId === "string" &&
    (event.scopeKind === "bot" || event.scopeKind === "thread") &&
    typeof event.scopeId === "string" &&
    isUiRevision(event.revision) &&
    typeof event.updatedAt === "string"
  );
}

export function invalidatesWidget(event: ForkEvent, widgetId: string): boolean {
  return isForkUiEvent(event) && event.widgetId === widgetId;
}
