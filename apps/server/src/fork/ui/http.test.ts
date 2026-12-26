import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as BotFiles from "../bot/BotFiles.ts";
import * as BotRuntime from "../bot/BotRuntime.ts";
import { AuthSessionId } from "@t3tools/contracts/baseSchemas";
import * as Context from "effect/Context";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { AuthOrchestrationOperateScope, AuthOrchestrationReadScope } from "@t3tools/contracts/auth";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as HttpRouter from "effect/http/HttpRouter";
import { describe, expect, it } from "@effect/vitest";
import { EnvironmentAuth } from "../../auth/EnvironmentAuth.ts";
import { createAttachmentId } from "../../attachmentStore.ts";
import { ServerConfig } from "../../config.ts";
import { ThreadManagementService } from "../../orchestration-v2/ThreadManagementService.ts";
import { uiRoutes } from "../http.ts";
import { SANDBOX_V2_CSP } from "./document.ts";
import { createForkUiRuntime, uiRuntimeLayer } from "./runtime.ts";
import { UiStore, uiStoreLayer } from "./store.ts";

describe("widget HTTP", () => {
  it("expires grants after two minutes and binds them to a widget", () => {
    const runtime = createForkUiRuntime();
    const { token, expiresAt } = runtime.mint(
      {
        widgetId: "a",
        attachmentId: "a",
        scopeId: "bot",
        scopeKind: "bot",
        sandboxVersion: 2,
        revision: 0,
        hasState: false,
        state: null,
        updatedAt: "now",
      },
      0,
    );
    expect(expiresAt).toBe("1970-01-01T00:02:00.000Z");
    expect(runtime.verify(token, "b", 119_999)).toBeNull();
    expect(runtime.verify(token, "a", 119_999)?.scopeId).toBe("bot");
    expect(runtime.verify(token, "a", 120_000)).toBeNull();
  });
  it.effect("authorizes snapshots and routes only a widget's scoped document grant", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const dir = yield* fs.makeTempDirectoryScoped();
      const attachmentId = createAttachmentId("worker", "html")!;
      yield* fs.writeFileString(
        path.join(dir, attachmentId + ".html"),
        "<!doctype html><script>author()</script>",
      );
      const config = Layer.effect(
        ServerConfig,
        Effect.map(ServerConfig, (base) => ({
          ...base,
          attachmentsDir: dir,
          stateDir: dir,
        })),
      ).pipe(
        Layer.provide(ServerConfig.layerTest(process.cwd(), dir)),
        Layer.provide(NodeServices.layer),
      );
      const bots = Context.get(
        yield* Layer.build(
          BotRuntime.layer.pipe(
            Layer.provide(BotFiles.layer),
            Layer.provide(config),
            Layer.provide(NodeServices.layer),
          ),
        ),
        BotRuntime.BotRuntime,
      );
      const botStore = yield* bots.store;
      yield* botStore.createBot(
        {
          id: "bot",
          name: "Widget bot",
          modelSelection: { instanceId: ProviderInstanceId.make("test"), model: "test" },
          createdAt: "2026-12-26",
        },
        "approval-required",
      );
      const store = Context.get(
        yield* Layer.build(
          uiStoreLayer.pipe(Layer.provide(config), Layer.provide(NodeServices.layer)),
        ),
        UiStore,
      );
      yield* store.register([
        {
          widgetId: "widget",
          scopeKind: "bot",
          scopeId: "bot",
          attachmentId,
          stateJson: null,
          at: "2026-12-26",
        },
      ]);
      const { handler, dispose } = HttpRouter.toWebHandler(
        uiRoutes.pipe(
          Layer.provideMerge(
            Layer.mergeAll(
              config,
              Layer.succeed(BotRuntime.BotRuntime, bots),
              Layer.succeed(UiStore, store),
              uiRuntimeLayer,
              NodeServices.layer,
              // oxlint-disable-next-line t3code/no-mock-soup-in-tests -- A Bot document never queries the thread scope.
              Layer.mock(ThreadManagementService)({}),
              // oxlint-disable-next-line t3code/no-mock-soup-in-tests -- Supply read and operate principals at the HTTP auth boundary.
              Layer.mock(EnvironmentAuth)({
                authenticateWebSocketUpgrade: (request) =>
                  Effect.succeed({
                    sessionId: AuthSessionId.make("test"),
                    subject: "test",
                    method: "bearer-access-token",
                    scopes: request.headers["x-read-only"]
                      ? [AuthOrchestrationReadScope]
                      : [AuthOrchestrationReadScope, AuthOrchestrationOperateScope],
                  }),
              }),
            ),
          ),
        ),
        { disableLogger: true },
      );
      yield* Effect.addFinalizer(() => Effect.promise(dispose));
      const request = (route: string, init?: RequestInit) =>
        Effect.promise(() =>
          handler(new Request("http://localhost/api/fork/ui/widgets/" + route, init)),
        );
      const save = (state: unknown, readOnly = false) =>
        request("widget/state", {
          method: "POST",
          body: JSON.stringify({ state, baseRevision: 0 }),
          headers: readOnly ? { "x-read-only": "1" } : {},
        });
      expect((yield* request("widget/state", { headers: { "if-none-match": "*" } })).status).toBe(
        200,
      );
      expect((yield* save(null, true)).status).toBe(403);
      expect((yield* save("你".repeat(22_000))).status).toBe(413);
      const oversized = yield* request("widget/state", {
        method: "POST",
        body: " ".repeat(96 * 1024) + '{"state":null,"baseRevision":0}',
      });
      expect(oversized.status).toBe(413);
      const saved = yield* save(null);
      expect(saved.status).toBe(200);
      expect(yield* Effect.promise(() => saved.json())).toMatchObject({
        hasState: true,
        revision: 1,
        state: null,
      });
      expect((yield* save("conflict")).status).toBe(409);
      expect((yield* request("widget/document?wsTicket=fake")).status).toBe(401);
      const minted = yield* request("widget/document-token", { method: "POST" });
      expect(minted.status).toBe(200);
      const { token } = (yield* Effect.promise(() => minted.json())) as { token: string };
      expect((yield* request("different/document?t3ui-doc-token=" + token)).status).toBe(401);
      const document = yield* request("widget/document?t3ui-doc-token=" + token);
      expect(document.status).toBe(200);
      expect(document.headers.get("content-security-policy")).toBe(SANDBOX_V2_CSP);
      expect(document.headers.get("cache-control")).toBe("private, no-store");
      const html = yield* Effect.promise(() => document.text());
      expect(html).toContain(String.raw`\"revision\":1`);
      expect(html).not.toContain(token);
      yield* botStore.deleteBot("bot");
      expect((yield* request("widget/document?t3ui-doc-token=" + token)).status).toBe(404);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});
