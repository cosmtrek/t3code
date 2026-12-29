import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as ServerConfig from "../config.ts";
import * as BotFiles from "./bot/BotFiles.ts";
import * as BotRuntime from "./bot/BotRuntime.ts";
import * as ChannelHub from "./channels/hub.ts";
import * as InboxRuntime from "./inbox/InboxRuntime.ts";
import { resolveThreadOrigin } from "./threadOrigin.ts";

describe("fork thread origin", () => {
  it.effect("resolves managed workers and both current and replaced Inbox threads", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-thread-origin-" });
      const runtime = Layer.merge(
        BotRuntime.layer.pipe(Layer.provide(BotFiles.layer)),
        InboxRuntime.layer.pipe(
          Layer.provide(ChannelHub.layer),
          Layer.provide(FetchHttpClient.layer),
        ),
      ).pipe(Layer.provide(ServerConfig.layerTest(root, root)));

      yield* Effect.gen(function* () {
        const at = "2026-12-01T00:00:00.000Z";
        const bots = yield* (yield* BotRuntime.BotRuntime).store;
        const inbox = (yield* InboxRuntime.InboxRuntime).store;
        yield* bots.createBot(
          {
            id: "bot",
            name: "Watch Bot",
            modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "test" },
            createdAt: at,
          },
          "auto",
        );
        const routineId = yield* bots.addRoutine("bot", {
          title: "Daily report",
          prompt: "Report",
          schedule: { type: "cron", expression: "0 9 * * *" },
          nextDueAt: null,
        });
        const owned = {
          botId: "bot",
          projectId: "project",
          itemId: null,
          follow: "attention" as const,
          createdAt: at,
        };
        yield* bots.addThread({ ...owned, threadId: "fork-bot_worker", routineId });
        const item = yield* bots.addThread(
          { ...owned, threadId: "fork-bot_item" },
          null,
          "Continue the report",
        );
        yield* bots.addThread({ ...owned, threadId: "fork-bot_work" });
        yield* bots.addThread({ ...owned, threadId: "fork-bot-memory_internal" });
        yield* bots.setWorkThread("bot", "fork-bot_work", "project");
        yield* bots.writeMemoryState("bot", {}, "fork-bot-memory_internal");

        const link = {
          delegationId: "delegation",
          channelId: "channel",
          conversationId: "conversation",
          projectId: "project",
          createdAt: at,
        };
        yield* inbox.saveDelegation({
          id: link.delegationId,
          channelId: link.channelId,
          conversationId: link.conversationId,
          conversationName: "Team chat",
          anchorMessageId: "message",
          scope: "chain",
          untilAt: null,
          preview: "Please investigate.",
          createdAt: at,
        });
        yield* inbox.addLink({ ...link, threadId: "fork-inbox:previous" });
        yield* inbox.addLink({ ...link, threadId: "fork-inbox:current" });
        yield* inbox.detachLink(link.delegationId, "fork-inbox:previous", "replaced", at);
        yield* inbox.addLink({
          ...link,
          delegationId: "missing-delegation",
          threadId: "fork-inbox:missing-origin",
        });

        expect(yield* resolveThreadOrigin("fork-bot_worker")).toEqual({
          origin: {
            kind: "bot",
            botId: "bot",
            botName: "Watch Bot",
            routineId,
            routineTitle: "Daily report",
            itemId: null,
            itemTitle: null,
          },
        });
        expect(yield* resolveThreadOrigin("fork-bot_item")).toEqual({
          origin: {
            kind: "bot",
            botId: "bot",
            botName: "Watch Bot",
            routineId: null,
            routineTitle: null,
            itemId: item!.id,
            itemTitle: "Continue the report",
          },
        });
        for (const threadId of ["fork-inbox:previous", "fork-inbox:current"]) {
          expect(yield* resolveThreadOrigin(threadId)).toEqual({
            origin: {
              kind: "inbox",
              channelId: "channel",
              conversationId: "conversation",
              conversationName: "Team chat",
              messageId: "message",
            },
          });
        }
        for (const threadId of [
          "fork-bot_work",
          "fork-bot-memory_internal",
          "fork-inbox:missing-origin",
          "unknown",
        ]) {
          expect(yield* resolveThreadOrigin(threadId)).toEqual({ origin: null });
        }
      }).pipe(Effect.provide(runtime));
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});
