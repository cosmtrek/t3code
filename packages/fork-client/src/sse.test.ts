import { expect, it } from "vite-plus/test";

import { invalidatesBot, type ForkEvent } from "./sse.ts";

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
