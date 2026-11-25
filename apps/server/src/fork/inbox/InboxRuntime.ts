/** Holds the channel hub and the inbox store for the life of the server. */
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schedule from "effect/Schedule";

import * as ServerConfig from "../../config.ts";
import * as ChannelHub from "../channels/hub.ts";
import type { HubEvent } from "../channels/hub.ts";
import * as InboxStore from "./store.ts";

export interface InboxRuntimeShape {
  readonly hub: ChannelHub.ChannelHub["Service"];
  readonly store: InboxStore.InboxStore["Service"];
  readonly channelsDir: string;
  readonly itemsDir: string;
  readonly subscribe: (listener: (event: HubEvent) => void) => Effect.Effect<Effect.Effect<void>>;
}

export class InboxRuntime extends Context.Service<InboxRuntime, InboxRuntimeShape>()(
  "t3/fork/inbox/InboxRuntime",
) {}

const MEDIA_RETENTION_MS = 30 * 24 * 3_600_000;
const CLEANUP_INTERVAL_MS = 24 * 3_600_000;

const pruneOldMedia = Effect.fn("InboxRuntime.pruneOldMedia")(function* (itemsDir: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const now = yield* Clock.currentTimeMillis;
  const readNames = (dir: string) => fs.readDirectory(dir).pipe(Effect.orElseSucceed(() => []));
  for (const item of yield* readNames(itemsDir)) {
    for (const thread of yield* readNames(path.join(itemsDir, item))) {
      const mediaDir = path.join(itemsDir, item, thread, "media");
      for (const file of yield* readNames(mediaDir)) {
        const filePath = path.join(mediaDir, file);
        yield* fs.stat(filePath).pipe(
          Effect.flatMap((stat) =>
            Option.exists(stat.mtime, (mtime) => now - mtime.getTime() > MEDIA_RETENTION_MS)
              ? fs.remove(filePath, { force: true })
              : Effect.void,
          ),
          Effect.ignore,
        );
      }
    }
  }
});

const make = Effect.gen(function* () {
  const config = yield* ServerConfig.ServerConfig;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const channelsDir = path.join(config.stateDir, "channels");
  const itemsDir = path.join(channelsDir, "items");
  yield* fs.makeDirectory(itemsDir, { recursive: true });
  const store = yield* InboxStore.make(path.join(channelsDir, "inbox.sqlite"));
  const hub = yield* ChannelHub.ChannelHub;
  yield* hub.start().pipe(
    Effect.catch((error) =>
      Effect.logWarning("Channels could not start; check channels.json.", {
        cause: String(error),
      }),
    ),
  );

  yield* pruneOldMedia(itemsDir).pipe(
    Effect.repeat(Schedule.fixed(CLEANUP_INTERVAL_MS)),
    Effect.forkScoped,
  );

  return {
    hub,
    store,
    channelsDir,
    itemsDir,
    subscribe: (listener) => hub.subscribe(listener),
  } satisfies InboxRuntimeShape;
});

export const layer = Layer.effect(InboxRuntime, make);
