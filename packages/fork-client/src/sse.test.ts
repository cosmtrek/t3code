import { expect, it } from "vite-plus/test";

import { invalidatesBot, invalidatesInbox, type ForkEvent } from "./sse.ts";

it.each([
  [{ type: "channels" }, true, true],
  [{ type: "inbox", channelId: "chat" }, true, true],
  [{ type: "inbox", channelId: "chat", conversationId: "current" }, true, true],
  [{ type: "inbox", channelId: "chat", conversationId: "other" }, true, false],
  [{ type: "inbox", channelId: "other", conversationId: "current" }, false, false],
  [{ type: "sync", channelId: "chat" }, false, false],
] satisfies Array<[ForkEvent, boolean, boolean]>)(
  "matches inbox invalidation %j",
  (event, list, detail) => {
    expect(invalidatesInbox(event, "chat")).toBe(list);
    expect(invalidatesInbox(event, "chat", "current")).toBe(detail);
  },
);

it.each([
  [{ type: "bots", botId: "bot", scope: "chat" }, true, false],
  [{ type: "bots", botId: "bot", scope: "profile" }, false, true],
  [{ type: "bots", botId: "bot" }, true, true],
  [{ type: "bots", botId: "other" }, false, false],
  [{ type: "bot-activity", botId: "bot" }, false, false],
] satisfies Array<[ForkEvent, boolean, boolean]>)(
  "matches bot invalidation %j",
  (event, chat, profile) => {
    expect(invalidatesBot(event, "bot", "chat")).toBe(chat);
    expect(invalidatesBot(event, "bot", "profile")).toBe(profile);
  },
);
