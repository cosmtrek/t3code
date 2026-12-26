import { uiStoreLayer } from "./ui/store.ts";
import { uiRuntimeLayer } from "./ui/runtime.ts";
import { ServerRuntimeStartup } from "../serverRuntimeStartup.ts";
/**
 * Everything this fork adds to the server, merged into one layer so `server.ts` carries a single
 * line for it. See "Inbox seams" in FORK.md.
 */
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as FetchHttpClient from "effect/http/FetchHttpClient";

import { ThreadManagementService } from "../orchestration-v2/ThreadManagementService.ts";
import { EventSinkV2 } from "../orchestration-v2/EventSink.ts";
import { layerEventSink } from "../orchestration-v2/runtimeLayer.ts";
import * as BotFiles from "./bot/BotFiles.ts";
import * as BotRuntime from "./bot/BotRuntime.ts";
import { startConnectors } from "./bot/connectors/registry.ts";
import { followThreads, reconcileThreads } from "./bot/events.ts";
import * as Bots from "./bot/operations.ts";
import * as BotThreadAccess from "./bot/threadAccess.ts";
import * as ChannelHub from "./channels/hub.ts";
import * as ProjectEnrichmentService from "../project/ProjectEnrichmentService.ts";
import * as ProjectService from "../project/ProjectService.ts";
import { externalDriverRevision } from "../sourceControl/builtInDrivers.ts";
import * as ServerSourceControlHost from "../sourceControl/ServerSourceControlHost.ts";
import * as ForgeHub from "./forges/hub.ts";
import { routesWithForgesLayer, uiRoutes } from "./http.ts";
import * as Artifacts from "./inbox/artifacts.ts";
import * as InboxRuntime from "./inbox/InboxRuntime.ts";
import { followLinkedThreads } from "./inbox/linkedThreads.ts";
import * as Inbox from "./inbox/operations.ts";

const linkedThreadsLayer = Layer.effectDiscard(
  Effect.gen(function* () {
    const sink = yield* EventSinkV2;
    // From the latest event on: the inbox reads current state on every fetch.
    yield* followLinkedThreads(sink.stream({ afterSequence: yield* sink.latestSequence() })).pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("The inbox stopped following linked threads.", { cause }),
      ),
      Effect.forkScoped,
    );
  }),
).pipe(Layer.provide(layerEventSink));

const botsLayer = Layer.effectDiscard(
  Effect.gen(function* () {
    const threads = yield* ThreadManagementService;
    const runtime = yield* BotRuntime.BotRuntime;
    const bots = yield* Bots.BotOperations;
    const startup = yield* ServerRuntimeStartup;
    // Nothing runs until a bot exists and restart recovery has installed its continuations.
    yield* startup.awaitCommandReady.pipe(
      Effect.andThen(runtime.active.await),
      Effect.andThen(
        // Follow first, then catch up, so a run that ends in between is not missed.
        Effect.all(
          [
            followThreads(threads.streamDomainEvents),
            Effect.yieldNow.pipe(
              Effect.andThen(bots.reconcile()),
              Effect.andThen(reconcileThreads()),
              // Catching up is best effort; it must not stop the following beside it.
              Effect.catchCause((cause) =>
                Effect.logWarning("Bots could not catch up after a restart.", { cause }),
              ),
            ),
            // Routines are checked twice a minute against their stored due times.
            Effect.suspend(() => bots.fireDueRoutines()).pipe(
              Effect.catchCause((cause) =>
                Effect.logWarning("Bot routines failed to fire.", { cause }),
              ),
              Effect.andThen(Effect.sleep("30 seconds")),
              Effect.forever,
            ),
            Effect.scoped(startConnectors),
          ],
          { concurrency: "unbounded", discard: true },
        ),
      ),
      Effect.catchCause((cause) =>
        Effect.logWarning("Bots stopped following their threads.", { cause }),
      ),
      Effect.forkScoped,
    );
  }),
);

const forgeIdentitiesLayer = Layer.effectDiscard(
  Effect.gen(function* () {
    const forges = yield* ForgeHub.ForgeHub;
    const projects = yield* ProjectService.ProjectService;
    const enrichment = yield* ProjectEnrichmentService.ProjectEnrichmentService;
    const refreshAll = projects.listShells().pipe(
      Effect.flatMap((shells) => {
        const roots = new Set<string>();
        for (const shell of shells) {
          roots.add(shell.workspaceRoot);
          for (const folder of shell.trackedFolders ?? []) roots.add(folder.path);
        }
        return Effect.forEach(
          roots,
          (root) => enrichment.refreshRepositoryIdentity(root).pipe(Effect.ignore),
          { concurrency: 4, discard: true },
        );
      }),
      Effect.catchCause((cause) =>
        Effect.logWarning("Could not refresh project repository identities after forge change.", {
          cause,
        }),
      ),
    );
    const trigger = yield* Queue.sliding<void>(1);
    let lastRevision = externalDriverRevision();
    const checkRevision = () => {
      const current = externalDriverRevision();
      if (current === lastRevision) return;
      lastRevision = current;
      Queue.offerUnsafe(trigger, undefined);
    };
    const unsubscribe = forges.subscribe(checkRevision);
    yield* Effect.addFinalizer(() => Effect.sync(unsubscribe));
    yield* Queue.take(trigger).pipe(Effect.andThen(refreshAll), Effect.forever, Effect.forkScoped);
    checkRevision();
  }),
);

const forgeLayer = ForgeHub.layer.pipe(Layer.provide(ServerSourceControlHost.layer));

export const layer = Layer.mergeAll(
  Layer.merge(routesWithForgesLayer, forgeIdentitiesLayer).pipe(Layer.provide(forgeLayer)),
  linkedThreadsLayer,
  uiRoutes,
  Layer.effectDiscard(Inbox.followBotFollowUps()),
  Layer.effectDiscard(
    Inbox.refreshThreadTools().pipe(
      Effect.catch((cause) =>
        Effect.logWarning("Could not list Inbox thread tools to refresh.", { cause }),
      ),
    ),
  ),
  botsLayer.pipe(Layer.provide(Layer.merge(Inbox.layer, Bots.layer))),
).pipe(
  Layer.provide(uiRuntimeLayer),
  Layer.provide(Artifacts.layer),
  Layer.provide(InboxRuntime.layer),
  Layer.provide(ChannelHub.layer.pipe(Layer.provide(FetchHttpClient.layer))),
);

export const botRuntimeLayer = BotThreadAccess.layer.pipe(
  Layer.provideMerge(
    Layer.merge(uiStoreLayer, BotRuntime.layer.pipe(Layer.provide(BotFiles.layer))),
  ),
);
