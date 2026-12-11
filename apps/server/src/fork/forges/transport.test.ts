import * as NodeURL from "node:url";
import { it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Queue from "effect/Queue";
import { expect } from "vite-plus/test";

import { methods } from "./protocol.ts";
import { makeForgeConnection, makeStdioTransport } from "./transport.ts";

const fixturePath = NodeURL.fileURLToPath(new URL("./fixtures/stdio-adapter.mjs", import.meta.url));
const url = (suffix: string) => ({ url: `https://forge.example.com/git/${suffix}` });
const target = { host: "forge.example.com", repository: "a/b/c", number: 42 };

it.live(
  "multiplexes real stdio, decodes notifications, and permits a new initialized child after exit",
  () =>
    Effect.gen(function* () {
      const pid = yield* Effect.scoped(
        Effect.gen(function* () {
          const raw = yield* makeStdioTransport({ command: process.execPath, args: [fixturePath] });
          const connection = yield* makeForgeConnection("fixture", raw);
          const events = yield* Queue.unbounded<string>();
          yield* Effect.acquireRelease(
            Effect.sync(() =>
              connection.subscribe((event) => {
                if (event) Queue.offerUnsafe(events, event.params.subscriptionId);
              }),
            ),
            (stop) => Effect.sync(stop),
          );
          const initial = yield* connection.call(methods.resolveUrl, url("pid"));
          expect(initial.body).toBe("Forge fixture ✓");
          const deferred = yield* connection
            .call(methods.resolveUrl, url("later"))
            .pipe(Effect.forkScoped);
          const subscription = yield* connection.call(methods.subscribe, target);
          expect(yield* Queue.take(events)).toBe(subscription.subscriptionId);
          yield* connection.call(methods.unsubscribe, subscription);
          expect((yield* connection.call(methods.resolveUrl, url("release"))).title).toBe(
            "release",
          );
          expect((yield* Fiber.join(deferred)).title).toBe("later");
          expect(connection.diagnostics()).toEqual(["[warn] [redacted]"]);
          const limited = yield* connection
            .call(methods.getChange, {
              ...target,
              number: 43,
              view: "summary",
            })
            .pipe(Effect.flip);
          expect(limited).toMatchObject({ code: "RATE_LIMITED", retryAt: 1796994000000 });
          const invalid = yield* connection.call(methods.resolveUrl, url("bad")).pipe(Effect.flip);
          expect(invalid.code).toBe("UPSTREAM_ERROR");

          const waiting = yield* connection
            .call(methods.resolveUrl, url("hang"))
            .pipe(Effect.flip, Effect.forkScoped);
          expect(yield* Queue.take(events)).toBe("fixture-hang");
          const exited = yield* connection.call(methods.resolveUrl, url("crash")).pipe(Effect.flip);
          expect(exited.code).toBe("UNAVAILABLE");
          expect((yield* Fiber.join(waiting)).code).toBe("UNAVAILABLE");
          const restarted = yield* connection.call(methods.resolveUrl, url("pid"));
          expect(restarted.title).not.toBe(initial.title);
          return Number(restarted.title);
        }),
      );
      expect(() => process.kill(pid, 0)).toThrow();
    }),
);

it.live("times out one request while keeping the adapter available to other requests", () =>
  Effect.gen(function* () {
    const raw = yield* makeStdioTransport(
      { command: process.execPath, args: [fixturePath] },
      { timeoutMs: 750 },
    );
    const connection = yield* makeForgeConnection("fixture", raw);
    yield* connection.initialize();
    const timeout = yield* connection.call(methods.resolveUrl, url("hang")).pipe(Effect.flip);
    expect(timeout.code).toBe("DEADLINE_EXCEEDED");
    expect((yield* connection.call(methods.resolveUrl, url("pid"))).body).toBe("Forge fixture ✓");
  }),
);
