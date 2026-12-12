import * as Schema from "effect/Schema";
import { ForkApiError } from "../http.ts";
import { invalidatesForges, type ForkEvent } from "../sse.ts";
import { ForgeClientDescriptor } from "./index.ts";

const decodeDescriptors = Schema.decodeUnknownSync(Schema.Array(ForgeClientDescriptor));
const RETRY_MS = [2_000, 5_000, 10_000] as const;

function transient(error: unknown): boolean {
  if (error instanceof ForkApiError) {
    return (
      error.status === 0 ||
      error.status >= 500 ||
      error.code === "unreachable" ||
      error.code === "network"
    );
  }
  return error instanceof TypeError;
}

export function makeForgeDescriptorSync<Id extends string>(options: {
  readonly read: (id: Id, signal: AbortSignal) => Promise<unknown>;
  readonly subscribe: (id: Id, listener: (event: ForkEvent) => void) => () => void;
  readonly update: (id: Id, descriptors: ReadonlyArray<ForgeClientDescriptor>) => void;
  readonly clear: (id: Id) => void;
}) {
  const active = new Map<Id, { count: number; readonly stop: () => void }>();
  return (id: Id) => {
    let watch = active.get(id);
    if (watch === undefined) {
      const controller = new AbortController();
      let requested = 0;
      let running = false;
      let failures = 0;
      let retry: ReturnType<typeof setTimeout> | undefined;
      const cancelRetry = () => {
        if (retry !== undefined) clearTimeout(retry);
        retry = undefined;
      };
      const refresh = async () => {
        cancelRetry();
        requested += 1;
        if (running) return;
        running = true;
        for (let revision = requested; !controller.signal.aborted; revision = requested) {
          try {
            const descriptors = decodeDescriptors(await options.read(id, controller.signal));
            if (!controller.signal.aborted && revision === requested) {
              failures = 0;
              options.update(id, descriptors);
            }
          } catch (error) {
            if (!controller.signal.aborted && revision === requested) {
              if (error instanceof ForkApiError && [401, 403, 404].includes(error.status)) {
                failures = 0;
                options.clear(id);
              } else if (transient(error)) {
                const delay = RETRY_MS[Math.min(failures++, RETRY_MS.length - 1)]!;
                // oxlint-disable-next-line effecttsgo/global-timers -- The fetch watcher runs outside Effect and owns this timer with its AbortController.
                retry = setTimeout(() => void refresh(), delay);
              }
            }
          }
          if (revision === requested) break;
        }
        running = false;
      };
      const unsubscribe = options.subscribe(id, (event) => {
        if (invalidatesForges(event)) {
          failures = 0;
          void refresh();
        }
      });
      watch = {
        count: 0,
        stop: () => {
          controller.abort();
          cancelRetry();
          unsubscribe();
          options.clear(id);
        },
      };
      active.set(id, watch);
      void refresh();
    }
    watch.count += 1;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      if (--watch.count === 0) {
        active.delete(id);
        watch.stop();
      }
    };
  };
}

export function reconcileForgeWatches<Id extends string>(
  active: Map<Id, () => void>,
  connected: ReadonlyArray<Id>,
  watch: (id: Id) => () => void,
) {
  const wanted = new Set(connected);
  for (const [id, stop] of active) {
    if (!wanted.has(id)) {
      stop();
      active.delete(id);
    }
  }
  for (const id of wanted) {
    if (!active.has(id)) active.set(id, watch(id));
  }
}
