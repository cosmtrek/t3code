import { createForkUiRuntime, ForkUiRuntime } from "./ui/runtime.ts";
import { uiStoreLayer } from "./ui/store.ts";
import { describe, expect, it } from "@effect/vitest";
import {
  AuthOrchestrationReadScope,
  AuthOrchestrationOperateScope,
  AuthSettingsWriteScope,
  AuthProvidersManageScope,
  type AuthEnvironmentScope,
} from "@t3tools/contracts/auth";
import { AuthSessionId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as Effect from "effect/Effect";
import * as Latch from "effect/Latch";
import * as Layer from "effect/Layer";
import * as Semaphore from "effect/Semaphore";
import * as Scope from "effect/Scope";
import * as HttpRouter from "effect/http/HttpRouter";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import * as ServerConfig from "../config.ts";
import * as ThreadLaunch from "../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as Project from "../project/ProjectService.ts";
import * as ManagedProjectFolders from "../project/ManagedProjectFolders.ts";
import * as ProviderSessions from "../orchestration-v2/ProviderSessionManager.ts";
import * as DocumentText from "../provider/DocumentText.ts";
import * as HtmlRender from "../htmlRender/HtmlRender.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as Hub from "./channels/hub.ts";
import * as Config from "./channels/config.ts";
import * as Artifacts from "./inbox/artifacts.ts";
import * as InboxRuntime from "./inbox/InboxRuntime.ts";
import * as InboxStore from "./inbox/store.ts";
import * as BotFiles from "./bot/BotFiles.ts";
import * as BotRuntime from "./bot/BotRuntime.ts";
import * as BotStore from "./bot/store.ts";
import * as Path from "effect/Path";
import { routesLayer, routesWithForgesLayer } from "./http.ts";
import { ForgeHub, type ForgeEvent } from "./forges/hub.ts";

const channel: Hub.ChannelView = {
  id: "chat",
  kind: "http-adapter",
  name: "Chat",
  baseUrl: "http://127.0.0.1:7341",
  tokenFile: "/fixture/token",
  enabled: true,
  status: "disabled",
  statusSince: "2026-01-01T00:00:00.000Z",
  lastCheckedAt: null,
  steps: [],
  tokenWarning: null,
  health: null,
  config: null,
  simulation: null,
};
const scopes = [AuthOrchestrationReadScope, AuthOrchestrationOperateScope, AuthSettingsWriteScope];
const fixture = Effect.fn("Test.forkHttp")(function* (
  allowed: ReadonlyArray<AuthEnvironmentScope> = scopes,
  seedBot = false,
  forgeLayer?: Layer.Layer<ForgeHub>,
  answered = false,
) {
  const inboxListeners = new Set<(event: Hub.HubEvent) => void>();
  const botListeners = new Set<(event: BotRuntime.BotEvent) => void>();
  const botEvents: BotRuntime.BotEvent[] = [];
  const subscribed = Promise.withResolvers<void>();
  const widgets = createForkUiRuntime();
  const hubLayer = Layer.mock(Hub.ChannelHub)({
    list: () => [channel],
    revision: () => 0,
    get: (id) => (id === channel.id ? channel : null),
    save: () =>
      Effect.fail(
        new Config.ChannelConfigError({ message: "Fixture invalid config.", field: "baseUrl" }),
      ),
    getMedia: () =>
      Effect.succeed({ status: 200, contentType: "image/png", body: new Uint8Array([1, 2, 3]) }),
  });
  const inboxLayer = Layer.effect(
    InboxRuntime.InboxRuntime,
    Effect.gen(function* () {
      const hub = yield* Hub.ChannelHub;
      return {
        hub,
        store: yield* InboxStore.make(":memory:").pipe(Effect.orDie),
        channelsDir: "/fixture",
        itemsDir: "/fixture/items",
        subscribe: (listener: (event: Hub.HubEvent) => void) =>
          Effect.sync(() => {
            inboxListeners.add(listener);
            return Effect.sync(() => {
              inboxListeners.delete(listener);
            });
          }),
      };
    }),
  ).pipe(Layer.provide(Layer.merge(hubLayer, NodeServices.layer)));
  const configLayer = ServerConfig.layerTest(process.cwd(), { prefix: "t3-fork-http-contract-" });
  const dependencies = Layer.mergeAll(
    inboxLayer,
    Layer.effect(
      BotRuntime.BotRuntime,
      Effect.gen(function* () {
        const { stateDir } = yield* ServerConfig.ServerConfig;
        const path = yield* Path.Path;
        const botsDir = path.join(stateDir, "bots");
        const files = yield* BotFiles.BotFiles;
        const store = seedBot ? yield* BotStore.make(path.join(botsDir, "bots.sqlite")) : null;
        if (store) {
          yield* store.createBot(
            {
              id: "bot",
              name: "Test bot",
              modelSelection: { instanceId: ProviderInstanceId.make("test"), model: "test" },
              createdAt: "2026-11-29T00:00:00.000Z",
            },
            "approval-required",
          );
          yield* files.ensureWorkspace(botsDir, "bot");
          yield* files.writeInstructions(botsDir, "bot", "Watch CI.");
          yield* files.memory.writeIndex(botsDir, "bot");
          yield* store.addChat({
            id: "message",
            botId: "bot",
            role: "user",
            text: "Hello",
            ...(answered ? { turnRunId: "answered" } : {}),
            createdAt: "2026-11-29T00:00:00.000Z",
          });
        }
        const scope = yield* Scope.Scope;
        return {
          files,
          botsDir,
          cliPath: "/fixture/bots/bin/t3bot",
          ensureCli: Effect.void,
          existingStore: () => store,
          store: store ? Effect.succeed(store) : Effect.die("This fixture has no bot store."),
          active: yield* Latch.make(),
          continuationScope: scope,
          continuationWaits: new Map(),
          turnLock: yield* Semaphore.make(1),
          threadStartLock: yield* Semaphore.make(1),
          memoryLock: yield* Semaphore.make(1),
          memoryThreads: new Map(),
          scheduleMemory: () => Effect.void,
          scheduleMessageDelivery: BotRuntime.makeMessageDelivery(scope),
          workThreads: new Map(),
          ownedThreads: new Map(),
          activity: new Map(),
          recentActivity: new Map(),
          publish: (botId, scope) => {
            const event = {
              type: "bots" as const,
              botId,
              ...(scope === undefined ? {} : { scope }),
            };
            botEvents.push(event);
            for (const listener of botListeners) listener(event);
          },
          publishActivity: () => undefined,
          subscribe: (listener: (event: BotRuntime.BotEvent) => void) => {
            botListeners.add(listener);
            subscribed.resolve();
            return () => {
              botListeners.delete(listener);
            };
          },
        };
      }),
    ).pipe(
      Layer.provide(BotFiles.layer),
      Layer.provide(configLayer),
      Layer.provide(NodeServices.layer),
    ),
    Artifacts.layer.pipe(Layer.provide(NodeServices.layer)),
    Layer.mock(Project.ProjectService)({ listShells: () => Effect.succeed([]) }),
    Layer.mock(ThreadManagement.ThreadManagementService)({}),
    Layer.mock(ThreadLaunch.ThreadLaunchService)({}),
    Layer.mock(ProviderSessions.ProviderSessionManagerV2)({}),
    Layer.mock(ManagedProjectFolders.ManagedProjectFolders)({ namedProjectsRoot: "/fixture" }),
    Layer.mock(ProviderRegistry.ProviderRegistry)({}),
    Layer.mock(DocumentText.DocumentText)({}),
    Layer.mock(HtmlRender.HtmlRender)({}),
    Layer.mock(ServerSettings.ServerSettingsService)({}),
    Layer.succeed(ForkUiRuntime, widgets),
    uiStoreLayer.pipe(Layer.provide(configLayer), Layer.provide(NodeServices.layer)),
    configLayer.pipe(Layer.provide(NodeServices.layer)),
    Layer.mock(EnvironmentAuth.EnvironmentAuth)({
      authenticateWebSocketUpgrade: () =>
        Effect.succeed({
          sessionId: AuthSessionId.make("contract"),
          subject: "contract",
          method: "bearer-access-token",
          scopes: allowed,
        }),
    }),
    NodeServices.layer,
  );
  const { handler, dispose } = HttpRouter.toWebHandler(
    (forgeLayer === undefined
      ? routesLayer
      : routesWithForgesLayer.pipe(Layer.provide(forgeLayer))
    ).pipe(Layer.provideMerge(dependencies)),
    { disableLogger: true },
  );
  yield* Effect.addFinalizer(() => Effect.promise(() => dispose()));
  const request = (path: string, init?: RequestInit) =>
    Effect.promise(() => handler(new Request(`http://localhost/api/fork${path}`, init)));
  const json = (path: string, input: unknown) =>
    request(path, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(input),
    });
  return {
    request,
    json,
    inboxListeners,
    botListeners,
    botEvents,
    widgets,
    subscribed: subscribed.promise,
  };
});

describe("fork HTTP contract", () => {
  it.effect("validates bot positions and publishes the saved order", () =>
    Effect.gen(function* () {
      const h = yield* fixture(scopes, true);
      for (const index of [-1, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
        const response = yield* h.json("/bots/reorder", { positions: [{ botId: "bot", index }] });
        expect(response.status).toBe(400);
      }
      expect(h.botEvents).toEqual([]);

      const response = yield* h.json("/bots/reorder", {
        positions: [
          { botId: "deleted", index: 0 },
          { botId: "bot", index: 4 },
        ],
      });
      expect(response.status).toBe(200);
      expect(h.botEvents).toEqual([{ type: "bots", botId: "bot" }]);
      const listing = yield* h.request("/bots");
      expect(yield* Effect.promise(() => listing.json())).toMatchObject({
        bots: [{ id: "bot", sortIndex: 4 }],
      });
    }).pipe(Effect.scoped),
  );

  it.effect("preserves successful JSON, null fields, omitted fields, and ETag revalidation", () =>
    Effect.gen(function* () {
      const h = yield* fixture();
      const response = yield* h.request("/channels");
      expect(response.status).toBe(200);
      expect(response.headers.get("cache-control")).toBe("private, no-cache");
      expect(yield* Effect.promise(() => response.json())).toEqual({
        channels: [{ ...channel, projectMatches: [] }],
      });
      const etag = response.headers.get("etag")!;
      expect(etag).toMatch(/^W\/".+"$/);
      const unchanged = yield* h.request("/channels", { headers: { "if-none-match": etag } });
      expect(unchanged.status).toBe(304);
      expect(unchanged.headers.get("etag")).toBe(etag);
      expect(yield* Effect.promise(() => unchanged.text())).toBe("");
      const bots = yield* h.request("/bots");
      expect(bots.status).toBe(200);
      expect(yield* Effect.promise(() => bots.json())).toEqual({ bots: [] });
      const overview = yield* h.request("/inbox/overview");
      expect(yield* Effect.promise(() => overview.json())).toEqual({
        channels: [
          {
            id: "chat",
            name: "Chat",
            kind: "http-adapter",
            status: "disabled",
            statusSince: channel.statusSince,
            lastSyncAt: null,
            selfName: null,
            access: { read: false, send: false, stale: false },
            capabilities: [],
            unreadCount: null,
            attention: null,
            error: null,
          },
        ],
      });
    }).pipe(Effect.scoped),
  );

  it.effect(
    "preserves validation, missing resources, adapter configuration, and bot token failures",
    () =>
      Effect.gen(function* () {
        const h = yield* fixture();
        const cases = [
          [
            yield* h.json("/channels/remove", {}),
            400,
            { code: "bad_request", message: "Name a channel." },
          ],
          [
            yield* h.json("/channels/save", {
              channel: {
                id: "chat",
                kind: "http-adapter",
                name: "Chat",
                baseUrl: "http://127.0.0.1:7341",
                tokenFile: "",
                enabled: false,
              },
            }),
            400,
            { code: "invalid_config", message: "Fixture invalid config.", field: "baseUrl" },
          ],
          [
            yield* h.request("/inbox/conversations?channelId=missing"),
            404,
            { code: "missing", message: "No such channel." },
          ],
          [
            yield* h.request("/bots/bot?botId=missing"),
            404,
            { code: "not_found", message: "That bot does not exist." },
          ],
          [
            yield* h.request("/bots/profile?botId="),
            400,
            { code: "bad_request", message: "Name a bot.", field: "botId" },
          ],
          [
            yield* h.request("/bots/profile?botId=missing"),
            404,
            { code: "not_found", message: "That bot does not exist." },
          ],
          [
            yield* h.json("/bots/create", {}),
            400,
            { code: "bad_request", message: "The request is not valid." },
          ],
          [
            yield* h.json("/bots/tool", { bot: "missing", argv: ["help"], stdin: "" }),
            401,
            { code: "unauthorized", message: "This bot's token was not accepted." },
          ],
        ] as const;
        for (const [response, status, body] of cases) {
          expect(response.status).toBe(status);
          expect(response.headers.get("cache-control")).toBe("no-store");
          expect(yield* Effect.promise(() => response.json())).toEqual(body);
        }
      }).pipe(Effect.scoped),
  );

  it.effect("requires operate scope for handler discovery and handoff", () =>
    Effect.gen(function* () {
      const readOnly = yield* fixture([AuthOrchestrationReadScope]);
      const handlers = "/bots/handlers?channelId=chat";
      const followUp = "/bots/follow-up";
      const target = {
        channelId: "chat",
        conversationId: "c",
        anchorMessageId: "m",
        scope: "chain",
      };
      expect((yield* readOnly.request(handlers)).status).toBe(403);
      expect((yield* readOnly.json(followUp, target)).status).toBe(403);
      const operator = yield* fixture();
      const response = yield* operator.request(handlers);
      expect(response.status).toBe(200);
      expect(yield* Effect.promise(() => response.json())).toEqual({ default: null, bots: [] });
      const rejected = yield* operator.json(followUp, target);
      expect(rejected.status).toBe(409);
      expect(yield* Effect.promise(() => rejected.json())).toMatchObject({ code: "channel_off" });
    }).pipe(Effect.scoped),
  );

  it.effect("serves chat and profile separately, preserving the original bot detail", () =>
    Effect.gen(function* () {
      const h = yield* fixture([AuthOrchestrationReadScope], true);
      const get = (path: string) =>
        h.request(path).pipe(
          Effect.flatMap((response) => {
            expect(response.status).toBe(200);
            expect(response.headers.get("cache-control")).toBe("private, no-cache");
            return Effect.promise(() => response.json() as Promise<Record<string, unknown>>);
          }),
        );
      const full = yield* get("/bots/bot?botId=bot");
      const chat = yield* get("/bots/bot?botId=bot&view=chat");
      const profile = yield* get("/bots/profile?botId=bot");
      expect(chat).toEqual({
        bot: {
          id: "bot",
          name: "Test bot",
          modelSelection: { instanceId: "test", model: "test" },
          workThreadId: null,
          paused: false,
        },
        workingSince: null,
        activity: null,
        recentActivity: [],
        chat: [
          {
            id: "message",
            botId: "bot",
            seq: 1,
            role: "user",
            text: "Hello",
            createdAt: "2026-11-29T00:00:00.000Z",
            turnRunId: null,
          },
        ],
        hasOlder: false,
        beforeSeq: null,
        questions: [],
        workspacePath: expect.stringMatching(/workspace$/),
      });
      expect(profile).toEqual({
        bot: {
          createdAt: "2026-11-29T00:00:00.000Z",
          workProjectId: null,
          lastTurnDay: null,
          turnsToday: 0,
          settings: expect.objectContaining({ turnsPerDay: 200 }),
        },
        instructions: "Watch CI.",
        items: [],
        threads: [],
        routines: [],
        memory: {
          path: expect.stringMatching(/memory$/),
          fileCount: 0,
          updatedAt: null,
          threadId: null,
          lastRun: null,
        },
        skills: [],
        connectors: expect.any(Array),
      });
      expect(full).toEqual({
        ...chat,
        ...profile,
        bot: {
          ...(chat.bot as object),
          ...(profile.bot as object),
          memoryThreadId: null,
          staleNoticedDay: null,
        },
      });
    }).pipe(Effect.scoped),
  );

  it.effect("round trips memory model settings with the existing operator scope", () =>
    Effect.gen(function* () {
      const reader = yield* fixture([AuthOrchestrationReadScope], true);
      const operator = yield* fixture(scopes, true);
      expect((yield* operator.json("/bots/pause", { botId: "bot", paused: true })).status).toBe(
        200,
      );
      const memoryModel = { instanceId: "test", model: "memory" };
      const body = { botId: "bot", settings: { turnsPerDay: 11, memoryModel } };
      expect((yield* reader.json("/bots/settings", body)).status).toBe(403);
      expect((yield* operator.json("/bots/settings", body)).status).toBe(200);
      expect(
        (yield* operator.json("/bots/settings", {
          botId: "bot",
          settings: { turnsPerDay: 12 },
        })).status,
      ).toBe(200);
      const profile = yield* operator.request("/bots/profile?botId=bot");
      expect(yield* Effect.promise(() => profile.json())).toMatchObject({
        bot: { settings: { memoryModel, turnsPerDay: 12 } },
      });
      expect(
        (yield* operator.json("/bots/settings", {
          botId: "bot",
          settings: { turnsPerDay: 12, memoryModel: null },
        })).status,
      ).toBe(200);
      const reset = yield* operator.request("/bots/profile?botId=bot");
      expect(yield* Effect.promise(() => reset.json())).toMatchObject({
        bot: { settings: { memoryModel: null } },
      });
    }).pipe(Effect.scoped),
  );

  it.effect("uses the Instructions and Memory routes with existing scope and file rules", () =>
    Effect.gen(function* () {
      const reader = yield* fixture([AuthOrchestrationReadScope], true);
      const operator = yield* fixture(scopes, true);
      const index = yield* reader.request("/bots/file?botId=bot&kind=memory&name=MEMORY.md");
      expect(index.status).toBe(200);
      expect(yield* Effect.promise(() => index.json())).toMatchObject({
        name: "MEMORY.md",
        text: expect.stringContaining("# Memory"),
      });
      for (const [kind, name, status] of [
        ["memory", "../instructions.md", 400],
        ["memory", "missing.md", 404],
        ["note", "MEMORY.md", 400],
      ] as const) {
        expect(
          (yield* reader.request(
            `/bots/file?botId=bot&kind=${kind}&name=${encodeURIComponent(name)}`,
          )).status,
        ).toBe(status);
      }
      const body = { botId: "bot", instructions: "Follow releases." };
      expect((yield* reader.json("/bots/instructions", body)).status).toBe(403);
      expect((yield* operator.json("/bots/instructions", body)).status).toBe(200);
      const profile = yield* operator.request("/bots/profile?botId=bot");
      expect(yield* Effect.promise(() => profile.json())).toMatchObject({
        instructions: body.instructions,
      });
      expect((yield* operator.request("/bots/note?botId=bot&name=MEMORY.md")).status).toBe(404);
      for (const path of ["/bots/role", "/bots/memory/forget", "/bots/memory/to-role"]) {
        expect((yield* operator.json(path, body)).status).toBe(404);
      }
    }).pipe(Effect.scoped),
  );

  it.effect("keeps JSON and upload limits and media response headers", () =>
    Effect.gen(function* () {
      const h = yield* fixture();
      for (const body of ["{", JSON.stringify({ payload: "x".repeat(256 * 1024) })]) {
        const response = yield* h.request("/bots/create", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body,
        });
        expect(response.status).toBe(400);
        expect(yield* Effect.promise(() => response.json())).toEqual({
          code: "bad_request",
          message: "Send JSON.",
        });
      }
      const large = yield* h.request("/inbox/upload?channelId=chat&name=file", {
        method: "POST",
        headers: { "content-length": String(100 * 1024 * 1024 + 1) },
        body: new Uint8Array([1]),
      });
      expect(large.status).toBe(413);
      expect(yield* Effect.promise(() => large.json())).toEqual({
        code: "too_large",
        message: "The file is larger than 100 MB.",
      });
      const media = yield* h.request("/inbox/media?channelId=chat&messageId=m&key=k&name=a.png");
      expect(media.status).toBe(200);
      expect(media.headers.get("content-type")).toContain("image/png");
      expect(media.headers.get("cache-control")).toBe("private, max-age=300");
      expect(media.headers.get("x-content-type-options")).toBe("nosniff");
      expect(media.headers.get("content-security-policy")).toBe(
        "default-src 'none'; style-src 'unsafe-inline'; sandbox",
      );
      expect(media.headers.get("content-disposition")).toBe(
        "attachment; filename=\"a.png\"; filename*=UTF-8''a.png",
      );
      expect(new Uint8Array(yield* Effect.promise(() => media.arrayBuffer()))).toEqual(
        new Uint8Array([1, 2, 3]),
      );
    }).pipe(Effect.scoped),
  );

  it.effect("requires each route's scope before executing its operation", () =>
    Effect.gen(function* () {
      const h = yield* fixture([]);
      for (const [path, method] of [
        ["/channels", "GET"],
        ["/channels/save", "POST"],
        ["/inbox/read", "POST"],
        ["/bots/create", "POST"],
        ["/bots/reorder", "POST"],
        ["/bots/bot?botId=bot&view=chat", "GET"],
        ["/bots/profile?botId=bot", "GET"],
        ["/bots/continue-options?botId=bot&messageId=message", "GET"],
        ["/bots/continue-in-thread", "POST"],
        ["/thread-origin?threadId=unknown", "GET"],
        ["/inbox/events", "GET"],
      ] as const) {
        const response = yield* h.request(path, { method });
        expect(response.status).toBe(403);
      }
    }).pipe(Effect.scoped),
  );
  it.effect(
    "exposes continuation options and provenance to readers and requires operate to launch",
    () =>
      Effect.gen(function* () {
        const reader = yield* fixture([AuthOrchestrationReadScope], true, undefined, true);
        const options = yield* reader.request("/bots/continue-options?botId=bot&messageId=message");
        expect(options.status).toBe(200);
        expect(yield* Effect.promise(() => options.json())).toMatchObject({ projects: [] });
        const launch = yield* reader.json("/bots/continue-in-thread", {
          botId: "bot",
          messageId: "message",
          projectId: "project",
        });
        expect(launch.status).toBe(403);
        const origin = yield* reader.request("/thread-origin?threadId=unknown");
        expect(origin.status).toBe(200);
        expect(yield* Effect.promise(() => origin.json())).toEqual({ origin: null });
        expect((yield* reader.request("/thread-origin?threadId=")).status).toBe(400);

        const operator = yield* fixture(scopes, true);
        const invalid = yield* operator.json("/bots/continue-in-thread", {
          botId: "bot",
          messageId: "missing",
          projectId: "project",
        });
        expect(invalid.status).toBe(404);
      }).pipe(Effect.scoped),
  );
  it.effect("gates Forge administration separately from its client descriptors", () =>
    Effect.gen(function* () {
      const forgeLayer = Layer.mock(ForgeHub)({
        descriptors: () => Effect.succeed([]),
        subscribe: () => () => undefined,
        list: () => Effect.succeed({ forges: [], configError: null }),
      });
      const narrow = yield* fixture(scopes, false, forgeLayer);
      expect((yield* narrow.request("/forges/descriptors")).status).toBe(200);
      expect((yield* narrow.request("/forges")).status).toBe(403);
      for (const method of ["save", "remove", "probe", "test", "simulate"]) {
        expect((yield* narrow.json(`/forges/${method}`, {})).status).toBe(403);
      }
      const admin = yield* fixture([AuthProvidersManageScope], false, forgeLayer);
      expect((yield* admin.request("/forges")).status).toBe(200);
      expect((yield* admin.request("/forges/descriptors")).status).toBe(403);
      const extraEnvironment = yield* admin.json("/forges/probe", {
        id: "fixture",
        kind: "stdio",
        enabled: true,
        command: "/fixture/adapter",
        args: [],
        env: {},
      });
      expect(extraEnvironment.status).toBe(400);
    }).pipe(Effect.scoped),
  );
  it.effect("preserves SSE framing and releases both event subscriptions", () =>
    Effect.gen(function* () {
      const forgeListeners = new Set<(event: ForgeEvent) => void>();
      const forgeLayer = Layer.mock(ForgeHub)({
        subscribe: (listener) => {
          forgeListeners.add(listener);
          return () => {
            forgeListeners.delete(listener);
          };
        },
      });
      const h = yield* fixture(scopes, false, forgeLayer);
      const response = yield* h.request("/inbox/events");
      expect(response.status).toBe(200);
      expect(response.headers.get("content-type")).toContain("text/event-stream");
      expect(response.headers.get("cache-control")).toBe("no-store, no-transform");
      expect(response.headers.get("x-accel-buffering")).toBe("no");
      const reader = yield* Effect.acquireRelease(
        Effect.sync(() => response.body!.getReader()),
        (reader) => Effect.promise(() => reader.cancel()),
      );
      const decoder = new TextDecoder();
      let buffered = "";
      // The heartbeat ticks once as the stream starts, so frames are read past ": ping".
      const read = () =>
        Effect.promise(async () => {
          for (;;) {
            const end = buffered.indexOf("\n\n");
            if (end !== -1) {
              const frame = buffered.slice(0, end + 2);
              buffered = buffered.slice(end + 2);
              if (frame !== ": ping\n\n") return frame;
              continue;
            }
            const chunk = await reader.read();
            if (chunk.done) return buffered;
            buffered += decoder.decode(chunk.value, { stream: true });
          }
        });
      expect(yield* read()).toBe(": open\n\n");
      yield* Effect.promise(() => h.subscribed);
      expect(yield* read()).toBe('data: {"type":"forges"}\n\n');
      for (const listener of h.inboxListeners) listener({ type: "inbox", channelId: "chat" });
      expect(yield* read()).toBe('data: {"type":"inbox","channelId":"chat"}\n\n');
      for (const listener of h.inboxListeners)
        listener({ type: "inbox", channelId: "chat", conversationId: "c1" });
      expect(yield* read()).toBe(
        'data: {"type":"inbox","channelId":"chat","conversationId":"c1"}\n\n',
      );
      for (const listener of h.botListeners) listener({ type: "bots", botId: "bot" });
      expect(yield* read()).toBe('data: {"type":"bots","botId":"bot"}\n\n');
      for (const listener of h.botListeners)
        listener({ type: "bots", botId: "bot", scope: "chat" });
      expect(yield* read()).toBe('data: {"type":"bots","botId":"bot","scope":"chat"}\n\n');
      for (const listener of forgeListeners) listener({ type: "forges" });
      expect(yield* read()).toBe('data: {"type":"forges"}\n\n');
      const widgetEvent = {
        type: "ui-state",
        widgetId: "widget",
        scopeKind: "bot",
        scopeId: "bot",
        revision: 2,
        updatedAt: "now",
      } as const;
      h.widgets.publish(widgetEvent);
      expect(yield* read()).toBe(`data: ${JSON.stringify(widgetEvent)}\n\n`);
      yield* Effect.promise(() => reader.cancel());
      expect(forgeListeners.size).toBe(0);
      expect(h.inboxListeners.size).toBe(0);
      expect(h.botListeners.size).toBe(0);
    }).pipe(Effect.scoped),
  );
});
