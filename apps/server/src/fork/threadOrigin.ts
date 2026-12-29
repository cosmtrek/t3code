import type { ThreadOriginResponse } from "@t3tools/fork-client/thread-origin";
import * as Effect from "effect/Effect";
import { BotRuntime } from "./bot/BotRuntime.ts";
import { InboxRuntime } from "./inbox/InboxRuntime.ts";

export const resolveThreadOrigin = Effect.fn("ForkThreadOrigin.resolve")(function* (
  threadId: string,
) {
  const bots = yield* BotRuntime;
  if (bots.workThreads.has(threadId) || bots.memoryThreads.has(threadId)) {
    return { origin: null } satisfies ThreadOriginResponse;
  }

  const store = bots.existingStore();
  const botOrigin = store === null ? null : yield* store.findOriginByThreadId(threadId);
  if (botOrigin !== null) return { origin: botOrigin } satisfies ThreadOriginResponse;

  const inbox = yield* InboxRuntime;
  return {
    origin: yield* inbox.store.findOriginByThreadId(threadId),
  } satisfies ThreadOriginResponse;
});
