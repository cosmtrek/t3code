/**
 * A linked thread's state shows in the inbox (Investigating, the thread card), but the inbox
 * reads it only on fetch. Its run and lifecycle events tell clients to fetch again.
 */
import type {
  OrchestrationV2DomainEvent,
  OrchestrationV2StoredEvent,
} from "@t3tools/contracts/orchestrationV2";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";

import { InboxRuntime } from "./InboxRuntime.ts";
import { reopenFromThread, settleFromDelegate } from "./operations.ts";

/** Events that change what the inbox shows about a thread; message streaming is left out. */
const LINKED_THREAD_EVENT_TYPES: ReadonlySet<string> = new Set([
  "run.updated",
  "thread.archived",
  "thread.unarchived",
  "thread.deleted",
  "thread.settled",
  "thread.unsettled",
] satisfies ReadonlyArray<OrchestrationV2DomainEvent["type"]>);

export const followLinkedThreads = Effect.fn("ForkInbox.followLinkedThreads")(function* <E, R>(
  events: Stream.Stream<OrchestrationV2StoredEvent, E, R>,
) {
  const { hub, store } = yield* InboxRuntime;
  // A run is updated many times (usage, checkpoints); the inbox only shows its status.
  const runStatus = new Map<string, string>();
  yield* events.pipe(
    Stream.filter(({ event }) => LINKED_THREAD_EVENT_TYPES.has(event.type)),
    Stream.runForEach(({ event }) =>
      Effect.gen(function* () {
        const channelId = yield* store.channelOfThread(event.threadId);
        if (channelId === null) return;
        if (event.type === "thread.deleted") {
          const at = DateTime.formatIso(yield* DateTime.now);
          for (const link of yield* store.listLinks(channelId)) {
            if (link.threadId === event.threadId && link.detachedAt === null) {
              yield* store.detachLink(link.delegationId, link.threadId, "deleted", at);
            }
          }
          yield* hub.publish({ type: "inbox", channelId });
          return;
        }
        if (event.type === "thread.settled" || event.type === "thread.unsettled") {
          const link = (yield* store.listLinks(channelId)).find(
            (candidate) => candidate.threadId === event.threadId && candidate.detachedAt === null,
          );
          if (link === undefined) return;
          if (event.type === "thread.unsettled") {
            yield* reopenFromThread(link, event.threadId);
          } else if (event.payload.settledAt !== null) {
            yield* settleFromDelegate(
              link,
              { threadId: event.threadId },
              DateTime.formatIso(event.payload.settledAt),
            );
          }
          return;
        }
        if (event.type === "run.updated") {
          const status = `${event.payload.id}:${event.payload.status}`;
          if (runStatus.get(event.threadId) === status) return;
          runStatus.set(event.threadId, status);
        }
        yield* hub.publish({ type: "inbox", channelId });
      }),
    ),
  );
});
