import { describe, expect, it } from "@effect/vitest";

import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as HttpRouter from "effect/http/HttpRouter";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { AuthOrchestrationReadScope } from "@t3tools/contracts/auth";
import { AuthSessionId } from "@t3tools/contracts/baseSchemas";
import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import { InboxRuntime } from "./inbox/InboxRuntime.ts";
import { BotRuntime } from "./bot/BotRuntime.ts";
import * as Artifacts from "./inbox/artifacts.ts";
import * as BotStore from "./bot/store.ts";
import * as InboxStore from "./inbox/store.ts";

import { BotOperations } from "./bot/operations.ts";
import type { InboxOperations } from "./inbox/operations.ts";
import { attachmentDisposition, okRevalidated, makeRoute, toolRoute } from "./http.ts";

describe("okRevalidated", () => {
  it("answers 304 to the tag it gave, weak or not, and 200 once the value changes", () => {
    const first = okRevalidated({ items: [1] }, undefined);
    const etag = first.headers["etag"]!;
    expect(first.status).toBe(200);
    expect(etag).toMatch(/^W\/".+"$/);
    expect(okRevalidated({ items: [1] }, etag).status).toBe(304);
    expect(okRevalidated({ items: [1] }, `"other", ${etag.slice(2)}`).status).toBe(304);
    expect(okRevalidated({ items: [2] }, etag).status).toBe(200);
  });
});

describe("attachmentDisposition", () => {
  it("keeps a quoted ASCII fallback and the real name in filename*", () => {
    expect(attachmentDisposition("763662624.mp4")).toBe(
      `attachment; filename="763662624.mp4"; filename*=UTF-8''763662624.mp4`,
    );
    expect(attachmentDisposition(`周报 "v2" (it's).pdf`)).toBe(
      `attachment; filename="__ _v2_ (it's).pdf"; filename*=UTF-8''%E5%91%A8%E6%8A%A5%20%22v2%22%20%28it%27s%29.pdf`,
    );
  });
});

// The routes under test never touch the fork runtimes, so empty stand-ins are enough.
const unusedService = <S>() => ({}) as S;

it.effect("limits Bot tool JSON separately from other Fork request bodies", () =>
  Effect.gen(function* () {
    const bot = {
      ...unusedService<BotOperations["Service"]>(),
      authenticateTool: (_token: string | undefined, input: unknown) =>
        Effect.succeed(input as { bot: string; argv: ReadonlyArray<string>; stdin: string }),
      runTool: () => Effect.succeed("Accepted."),
    };
    const { handler, dispose } = HttpRouter.toWebHandler(
      toolRoute(
        bot,
        unusedService<InboxOperations["Service"]>(),
        unusedService<InboxRuntime["Service"]>(),
        unusedService<BotRuntime["Service"]>(),
        unusedService<Artifacts.Artifacts["Service"]>(),
      ),
      { disableLogger: true },
    );
    yield* Effect.addFinalizer(() => Effect.promise(dispose));
    const request = (stdin: string) =>
      Effect.promise(() =>
        handler(
          new Request("http://localhost/api/fork/bots/tool", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              bot: "bot",
              argv: ["render", "--title", "Chart", "-"],
              stdin,
              stdinEncoding: "base64",
            }),
          }),
          Context.empty() as Parameters<typeof handler>[1],
        ),
      );
    expect((yield* request(Buffer.alloc(512_000, 34).toString("base64"))).status).toBe(200);
    expect((yield* request("x".repeat(768 * 1024))).status).toBe(400);
  }),
);

describe("makeRoute", () => {
  it.effect("keeps the legacy defect's HTTP 500 response for a store failure", () =>
    Effect.gen(function* () {
      const store = yield* InboxStore.make(":memory:");
      yield* store.close();
      const botStore = yield* BotStore.make(":memory:");
      yield* botStore.close();
      const route = makeRoute(
        unusedService<InboxRuntime["Service"]>(),
        unusedService<BotRuntime["Service"]>(),
        unusedService<Artifacts.Artifacts["Service"]>(),
      );
      const { handler, dispose } = HttpRouter.toWebHandler(
        Layer.mergeAll(
          route(
            "GET",
            "/legacy",
            AuthOrchestrationReadScope,
            Effect.sync(() => {
              throw new Error("database is not open");
            }),
          ),
          route("GET", "/store", AuthOrchestrationReadScope, store.listConversationReads("a")),
          route("GET", "/bot-store", AuthOrchestrationReadScope, botStore.listBots()),
        ).pipe(
          Layer.provideMerge(
            Layer.mock(EnvironmentAuth.EnvironmentAuth)({
              authenticateWebSocketUpgrade: () =>
                Effect.succeed({
                  sessionId: AuthSessionId.make("test"),
                  subject: "test",
                  method: "bearer-access-token",
                  scopes: [AuthOrchestrationReadScope],
                }),
            }),
          ),
        ),
        { disableLogger: true },
      );
      yield* Effect.addFinalizer(() => Effect.promise(() => dispose()));
      const read = (path: string) =>
        Effect.promise(async () => {
          const response = await handler(new Request(`http://localhost${path}`));
          return {
            status: response.status,
            headers: [...response.headers],
            body: await response.text(),
          };
        });
      const before = yield* read("/legacy");
      const after = yield* read("/store");
      expect(before.status).toBe(500);
      expect(before.body).toBe("");
      expect(after).toEqual(before);
      expect(yield* read("/bot-store")).toEqual(before);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});
