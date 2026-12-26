import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import { isBotThreadGraduated } from "@t3tools/fork-client/bots";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as ThreadManagement from "../../orchestration-v2/ThreadManagementService.ts";
import { BotRuntime } from "./BotRuntime.ts";

export class BotThreadAccess extends Context.Service<
  BotThreadAccess,
  {
    readonly hiddenKind: (threadId: ThreadId) => Effect.Effect<"work" | "memory" | "worker" | null>;
  }
>()("t3/fork/bot/threadAccess/BotThreadAccess") {}

export const layer = Layer.effect(
  BotThreadAccess,
  Effect.gen(function* () {
    const runtime = yield* BotRuntime;
    const threads = yield* ThreadManagement.ThreadManagementService;
    return BotThreadAccess.of({
      hiddenKind: Effect.fn("BotThreadAccess.hiddenKind")(function* (threadId) {
        if (runtime.workThreads.has(threadId)) return "work";
        if (runtime.memoryThreads.has(threadId)) return "memory";
        if (!runtime.ownedThreads.has(threadId)) return null;
        const shell = yield* threads
          .getThreadShell(threadId)
          .pipe(Effect.orElseSucceed(() => null));
        return shell !== null && isBotThreadGraduated(shell, yield* Clock.currentTimeMillis)
          ? null
          : "worker";
      }),
    });
  }),
);
