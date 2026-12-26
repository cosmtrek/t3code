/**
 * The inbox and channel settings, as plain HTTP routes under `/api/fork/` so contracts stay
 * untouched. Clients authenticate like the device hub proxy: a session cookie, or a `wsTicket`
 * query parameter minted for media.
 */
// oxlint-disable-next-line effecttsgo/node-builtin-import -- a synchronous hash for ETags.
import * as NodeCrypto from "node:crypto";
import {
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  AuthSettingsWriteScope,
  AuthProvidersManageScope,
  type AuthEnvironmentScope,
} from "@t3tools/contracts/auth";
import * as ByteSize from "effect/ByteSize";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type * as PlatformError from "effect/PlatformError";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as HttpIncomingMessage from "effect/http/HttpIncomingMessage";

import { authenticateMediaRequest } from "../auth/http.ts";
import { ThreadLaunchBaseRefError } from "../orchestration-v2/ThreadLaunchService.ts";
import { requestUrl } from "../requestUrl.ts";
import { BotRuntime, type BotEvent, type BotRuntimeError } from "./bot/BotRuntime.ts";
import * as Bots from "./bot/operations.ts";
import { BotOperationError, BotRejection, describeBotError } from "./bot/errors.ts";
import { isChannelConfigError } from "./channels/config.ts";
import { isAdapterRequestError, isChannelUnavailableError, type HubEvent } from "./channels/hub.ts";
import {
  ForgeConfigEntry,
  ForgeConfigError,
  ForgeIdInput,
  ForgeSaveInput,
  ForgeSimulateInput,
} from "./forges/config.ts";
import { ForgeHub, type ForgeEvent } from "./forges/hub.ts";
import { InboxRuntime, type InboxRuntimeShape } from "./inbox/InboxRuntime.ts";
import * as Artifacts from "./inbox/artifacts.ts";
import * as Inbox from "./inbox/operations.ts";
import type * as BotStore from "./bot/store.ts";
import type * as InboxStore from "./inbox/store.ts";

const FORK_ROUTE_PREFIX = "/api/fork";
const FORGES = `${FORK_ROUTE_PREFIX}/forges`;
const CHANNELS = `${FORK_ROUTE_PREFIX}/channels`;
const INBOX = `${FORK_ROUTE_PREFIX}/inbox`;
const BOTS = `${FORK_ROUTE_PREFIX}/bots`;

const NO_STORE = { "cache-control": "no-store" };
const JSON_MAX_BODY_BYTES = 256 * 1024;
class ForkRequestError extends Schema.TaggedError<
  ForkRequestError,
  { readonly brand: unique symbol }
>()("ForkRequestError", {
  status: Schema.Number,
  code: Schema.String,
  detail: Schema.String,
  cause: Schema.optional(Schema.Defect()),
}) {}

const TOO_LARGE = new ForkRequestError({
  status: 413,
  code: "too_large",
  detail: "The file is larger than 100 MB.",
});
const HEARTBEAT_INTERVAL = Duration.seconds(20);

const errorResponse = (error: {
  readonly status: number;
  readonly code: string;
  readonly detail: string;
  readonly field?: string | undefined;
}) =>
  HttpServerResponse.jsonUnsafe(
    { code: error.code, message: error.detail, ...(error.field ? { field: error.field } : {}) },
    { status: error.status, headers: NO_STORE },
  );

const inboxRejectionStatus = {
  bad_request: 400,
  unauthorized: 401,
  missing: 404,
  scope_too_long: 422,
  empty_scope: 422,
  delivery_unknown: 502,
  upload_failed: 502,
} satisfies Record<Inbox.InboxRejection["code"], number>;

const isBaseRefError = Schema.is(ThreadLaunchBaseRefError);

export const inboxErrorResponse = (error: Inbox.InboxOperationError | Inbox.InboxRejection) => {
  const detail = Inbox.describeInboxError(error);
  if (error._tag === "InboxRejection") {
    return errorResponse({
      status: inboxRejectionStatus[error.code],
      code: error.code === "empty_scope" ? "missing" : error.code,
      field: error.field,
      detail,
    });
  }
  const { cause } = error;
  if (isChannelUnavailableError(cause)) {
    return errorResponse({
      status: cause.status === "missing" ? 404 : 409,
      code: cause.status,
      detail,
    });
  }
  if (isAdapterRequestError(cause)) return errorResponse({ status: 502, code: cause.code, detail });
  if (isBaseRefError(cause)) {
    return errorResponse({ status: 400, code: "bad_request", field: "workspaceStrategy", detail });
  }
  if (isChannelConfigError(cause)) {
    return errorResponse({ status: 400, code: "invalid_config", field: cause.field, detail });
  }
  return errorResponse({ status: 500, code: "internal", detail });
};

const botRejectionStatus = {
  bad_request: 400,
  not_found: 404,
  scratch_unavailable: 409,
  work_thread_no_run: 500,
  unauthorized: 401,
  tool_error: 400,
  question_closed: 409,
  channel_off: 409,
  no_bot: 404,
} satisfies Record<BotRejection["code"], number>;

export const botErrorResponse = (error: BotRejection | BotOperationError) => {
  const detail = describeBotError(error);
  if (error._tag === "BotRejection") {
    return errorResponse({
      status: botRejectionStatus[error.code],
      code: error.code === "work_thread_no_run" ? "internal" : error.code,
      field: error.field,
      detail,
    });
  }
  switch (error.stage) {
    case "set-runtime-mode":
      return errorResponse({ status: 400, code: "bad_request", field: "runtimeMode", detail });
    case "launch-owned-thread":
    case "send-to-owned-thread":
    case "settle-owned-thread":
    case "read-owned-thread":
      return errorResponse({ status: 400, code: "tool_error", detail });
    default:
      return errorResponse({ status: 500, code: "internal", detail });
  }
};

const forgeErrors = {
  invalid: { status: 400, detail: "Send a valid forge configuration or request." },
  "not-found": { status: 404, detail: "The forge instance was not found." },
  conflict: { status: 409, detail: "A forge instance already uses this id." },
  managed: { status: 403, detail: "A managed policy locks provider configuration." },
  storage: { status: 500, detail: "The forge configuration could not be saved." },
} as const;

const forkErrorHandlers = {
  ForkRequestError: (error: ForkRequestError) => Effect.succeed(errorResponse(error)),
  BotRejection: (error: BotRejection) => Effect.succeed(botErrorResponse(error)),
  BotOperationError: (error: BotOperationError) => Effect.succeed(botErrorResponse(error)),
  InboxOperationError: (error: Inbox.InboxOperationError) =>
    Effect.succeed(inboxErrorResponse(error)),
  InboxRejection: (error: Inbox.InboxRejection) => Effect.succeed(inboxErrorResponse(error)),
  InboxContextError: (error: Inbox.InboxContextError) =>
    error.stage === "thread-tool"
      ? Effect.succeed(
          errorResponse({
            status: 500,
            code: "internal",
            detail: "The Inbox thread tool could not read its context.",
          }),
        )
      : Effect.fail(error),
};

const ok = (value: unknown) => HttpServerResponse.jsonUnsafe(value, { headers: NO_STORE });

/**
 * Reads revalidate through the browser's own cache: it sends If-None-Match by itself, which a
 * custom header would not do without a CORS preflight, and an unchanged answer costs a 304.
 */
const REVALIDATE = { "cache-control": "private, no-cache" };

export const okRevalidated = (value: unknown, ifNoneMatch: string | undefined) => {
  const text = JSON.stringify(value);
  const tag = NodeCrypto.createHash("sha1").update(text).digest("base64url");
  // Weak: compression may re-encode the body; the JSON is what the tag stands for.
  const etag = `W/"${tag}"`;
  const unchanged = ifNoneMatch
    ?.split(",")
    .some((candidate) => candidate.trim().replace(/^W\//i, "") === `"${tag}"`);
  return unchanged
    ? HttpServerResponse.empty({ status: 304, headers: { ...REVALIDATE, etag } })
    : HttpServerResponse.text(text, {
        contentType: "application/json",
        headers: { ...REVALIDATE, etag },
      });
};

const query = Effect.map(HttpServerRequest.HttpServerRequest, (request) =>
  Option.match(requestUrl(request), {
    onNone: () => new URLSearchParams(),
    onSome: (url) => url.searchParams,
  }),
);

const jsonBody = Effect.fn("Fork.jsonBody")(function* (maxBytes: number) {
  const request = yield* HttpServerRequest.HttpServerRequest;
  return yield* request.json.pipe(
    Effect.provideService(HttpIncomingMessage.MaxBodySize, ByteSize.bytes(maxBytes)),
    Effect.mapError(
      (cause) =>
        new ForkRequestError({ status: 400, code: "bad_request", detail: "Send JSON.", cause }),
    ),
  );
});

const body = jsonBody(JSON_MAX_BODY_BYTES);

const fileBody = Effect.gen(function* () {
  const request = yield* HttpServerRequest.HttpServerRequest;
  if (Number(request.headers["content-length"] ?? "0") > Inbox.UPLOAD_MAX_BYTES) {
    return yield* TOO_LARGE;
  }
  return new Uint8Array(
    yield* request.arrayBuffer.pipe(
      Effect.provideService(
        HttpIncomingMessage.MaxBodySize,
        ByteSize.bytes(Inbox.UPLOAD_MAX_BYTES),
      ),
      Effect.mapError(() => TOO_LARGE),
    ),
  );
});

export const makeRoute =
  (
    runtime: InboxRuntimeShape,
    bots: BotRuntime["Service"],
    contextFiles: Artifacts.Artifacts["Service"],
  ) =>
  <A, R>(
    method: "GET" | "POST",
    path: HttpRouter.PathInput,
    scope: AuthEnvironmentScope,
    handle: Effect.Effect<
      A,
      | ForkRequestError
      | ForgeConfigError
      | BotRejection
      | BotOperationError
      | Inbox.InboxContextError
      | Inbox.InboxOperationError
      | Inbox.InboxRejection
      | BotRuntimeError
      | PlatformError.PlatformError
      | InboxStore.InboxStoreError
      | BotStore.BotStoreError,
      R
    >,
  ) =>
    HttpRouter.add(
      method,
      path,
      Effect.gen(function* () {
        yield* authenticateMediaRequest(scope);
        const request = yield* HttpServerRequest.HttpServerRequest;
        return yield* handle.pipe(
          Effect.provideService(InboxRuntime, runtime),
          Effect.provideService(BotRuntime, bots),
          Effect.provideService(Artifacts.Artifacts, contextFiles),
          Effect.map((value) =>
            HttpServerResponse.isHttpServerResponse(value)
              ? value
              : method === "GET"
                ? okRevalidated(value, request.headers["if-none-match"])
                : ok(value),
          ),
          Effect.catchTags({
            ...forkErrorHandlers,
            ForgeConfigError: (error: ForgeConfigError) =>
              Effect.succeed(
                errorResponse({
                  ...forgeErrors[error.reason],
                  code: error.reason,
                }),
              ),
          }),
        );
      }),
    );

const channelIdOf = (input: unknown) =>
  typeof input === "object" && input !== null && typeof Reflect.get(input, "channelId") === "string"
    ? Effect.succeed(Reflect.get(input, "channelId") as string)
    : Effect.fail(
        new ForkRequestError({ status: 400, code: "bad_request", detail: "Name a channel." }),
      );

/** One stream for every fork view: inbox and channel changes, and which bot changed. */
const eventsRoute = (
  runtime: InboxRuntimeShape,
  bots: BotRuntime["Service"],
  forges?: ForgeHub["Service"],
) =>
  HttpRouter.add(
    "GET",
    `${INBOX}/events`,
    Effect.gen(function* () {
      yield* authenticateMediaRequest(AuthOrchestrationReadScope);
      const events = Stream.callback<HubEvent | BotEvent | ForgeEvent>((queue) =>
        Effect.acquireRelease(
          Effect.gen(function* () {
            const offer = (event: HubEvent | BotEvent | ForgeEvent) =>
              Queue.offerUnsafe(queue, event);
            const stopInbox = yield* runtime.subscribe(offer);
            const stopBots = bots.subscribe(offer);
            const stopForges = forges?.subscribe(offer);
            if (forges !== undefined) offer({ type: "forges" });
            return stopInbox.pipe(
              Effect.andThen(
                Effect.sync(() => {
                  stopBots();
                  stopForges?.();
                }),
              ),
            );
          }),
          (unsubscribe) => unsubscribe,
        ),
      ).pipe(Stream.map((event) => `data: ${JSON.stringify(event)}\n\n`));
      const heartbeat = Stream.tick(HEARTBEAT_INTERVAL).pipe(Stream.map(() => ": ping\n\n"));
      return HttpServerResponse.stream(
        Stream.make(": open\n\n").pipe(
          Stream.concat(events.pipe(Stream.merge(heartbeat, { haltStrategy: "left" }))),
          Stream.encodeText,
        ),
        {
          contentType: "text/event-stream",
          headers: { "cache-control": "no-store, no-transform", "x-accel-buffering": "no" },
        },
      );
    }),
  );

/** The `t3bot` CLI in a bot's work thread: no session, the bot's own token instead. */
export const toolRoute = (
  bot: Bots.BotOperations["Service"],
  inbox: Inbox.InboxOperations["Service"],
  runtime: InboxRuntimeShape,
  bots: BotRuntime["Service"],
  contextFiles: Artifacts.Artifacts["Service"],
) =>
  HttpRouter.add(
    "POST",
    `${BOTS}/tool`,
    Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest;
      const input = yield* jsonBody(768 * 1024);
      const tool = yield* bot.authenticateTool(request.headers["authorization"], input);
      return ok({ output: yield* bot.runTool(tool) });
    }).pipe(
      Effect.provideService(BotRuntime, bots),
      Effect.provideService(Artifacts.Artifacts, contextFiles),
      Effect.provideService(InboxRuntime, runtime),
      Effect.provideService(Inbox.InboxOperations, inbox),
      Effect.catchTags(forkErrorHandlers),
    ),
  );

/** The ASCII fallback keeps old clients working; `filename*` carries the real name. */
export const attachmentDisposition = (name: string) =>
  `attachment; filename="${name.replace(/[^\x20-\x7e]|["\\]/g, "_")}"; filename*=UTF-8''${encodeURIComponent(name).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)}`;

const mediaRoute = (route: ReturnType<typeof makeRoute>, inbox: Inbox.InboxOperations["Service"]) =>
  route(
    "GET",
    `${INBOX}/media`,
    AuthOrchestrationReadScope,
    Effect.gen(function* () {
      const params = yield* query;
      const response = yield* inbox.media(params);
      const name = params.get("name");
      return HttpServerResponse.uint8Array(response.body, {
        contentType: response.contentType ?? "application/octet-stream",
        headers: {
          ...(name ? { "content-disposition": attachmentDisposition(name) } : {}),
          "cache-control": "private, max-age=300",
          "x-content-type-options": "nosniff",
          // An adapter's file never runs as a page on this origin.
          "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; sandbox",
        },
      });
    }),
  );

const forgeBody = <S extends Schema.ConstraintDecoder<unknown>>(schema: S) => {
  const decode = Schema.decodeUnknownEffect(schema, { onExcessProperty: "error" });
  return body.pipe(
    Effect.flatMap(decode),
    Effect.catchTags({
      SchemaError: (cause) => new ForgeConfigError({ reason: "invalid", cause }),
    }),
  );
};

const forgeRoutes = (route: ReturnType<typeof makeRoute>, forges: ForgeHub["Service"]) =>
  Layer.mergeAll(
    route("GET", FORGES, AuthProvidersManageScope, forges.list().pipe(Effect.map(ok))),
    route("GET", `${FORGES}/descriptors`, AuthOrchestrationReadScope, forges.descriptors()),
    route(
      "POST",
      `${FORGES}/save`,
      AuthProvidersManageScope,
      forgeBody(ForgeSaveInput).pipe(
        Effect.flatMap(({ forge, create }) => forges.save(forge, create === true)),
      ),
    ),
    route(
      "POST",
      `${FORGES}/remove`,
      AuthProvidersManageScope,
      forgeBody(ForgeIdInput).pipe(Effect.flatMap(({ instanceId }) => forges.remove(instanceId))),
    ),
    route(
      "POST",
      `${FORGES}/test`,
      AuthProvidersManageScope,
      forgeBody(ForgeIdInput).pipe(Effect.flatMap(({ instanceId }) => forges.test(instanceId))),
    ),
    route(
      "POST",
      `${FORGES}/probe`,
      AuthProvidersManageScope,
      forgeBody(ForgeConfigEntry).pipe(Effect.flatMap(forges.probe)),
    ),
    route(
      "POST",
      `${FORGES}/simulate`,
      AuthProvidersManageScope,
      forgeBody(ForgeSimulateInput).pipe(Effect.flatMap(({ state }) => forges.simulate(state))),
    ),
  );

const routes = (
  bot: Bots.BotOperations["Service"],
  inbox: Inbox.InboxOperations["Service"],
  runtime: InboxRuntimeShape,
  bots: BotRuntime["Service"],
  contextFiles: Artifacts.Artifacts["Service"],
  forges?: ForgeHub["Service"],
) => {
  const route = makeRoute(runtime, bots, contextFiles);
  return Layer.mergeAll(
    route("GET", CHANNELS, AuthOrchestrationReadScope, inbox.listChannels()),
    route(
      "POST",
      `${CHANNELS}/save`,
      AuthSettingsWriteScope,
      Effect.gen(function* () {
        const input = yield* body;
        const create =
          typeof input === "object" && input !== null && Reflect.get(input, "create") === true;
        return yield* inbox.saveChannel(Reflect.get(input as object, "channel"), { create });
      }),
    ),
    route(
      "POST",
      `${CHANNELS}/remove`,
      AuthSettingsWriteScope,
      body.pipe(Effect.flatMap(channelIdOf), Effect.flatMap(inbox.removeChannel)),
    ),
    route(
      "POST",
      `${CHANNELS}/probe`,
      AuthSettingsWriteScope,
      body.pipe(Effect.flatMap(inbox.probeChannel)),
    ),
    route(
      "POST",
      `${CHANNELS}/simulate`,
      AuthSettingsWriteScope,
      body.pipe(Effect.flatMap(inbox.simulateChannel)),
    ),
    route(
      "POST",
      `${CHANNELS}/test`,
      AuthOrchestrationReadScope,
      body.pipe(Effect.flatMap(channelIdOf), Effect.flatMap(inbox.testChannel)),
    ),
    route("GET", `${INBOX}/overview`, AuthOrchestrationReadScope, inbox.overview()),
    route(
      "GET",
      `${INBOX}/conversations`,
      AuthOrchestrationReadScope,
      query.pipe(
        Effect.flatMap((params) => channelIdOf({ channelId: params.get("channelId") })),
        Effect.flatMap(inbox.listInbox),
      ),
    ),
    route(
      "GET",
      `${INBOX}/delegation`,
      AuthOrchestrationReadScope,
      query.pipe(Effect.flatMap(inbox.readDelegation)),
    ),
    route(
      "GET",
      `${INBOX}/conversation`,
      AuthOrchestrationReadScope,
      query.pipe(Effect.flatMap(inbox.readConversation)),
    ),
    route(
      "GET",
      `${INBOX}/delegate-options`,
      AuthOrchestrationReadScope,
      query.pipe(Effect.flatMap(inbox.delegateOptions)),
    ),
    route(
      "POST",
      `${INBOX}/read`,
      AuthOrchestrationOperateScope,
      body.pipe(Effect.flatMap(inbox.setRead)),
    ),
    route(
      "POST",
      `${INBOX}/seen`,
      AuthOrchestrationOperateScope,
      body.pipe(Effect.flatMap(inbox.markSeen)),
    ),
    route(
      "POST",
      `${INBOX}/settle`,
      AuthOrchestrationOperateScope,
      body.pipe(Effect.flatMap(inbox.settle)),
    ),
    route(
      "POST",
      `${INBOX}/read-all`,
      AuthOrchestrationOperateScope,
      body.pipe(Effect.flatMap(inbox.markAllRead)),
    ),
    route(
      "POST",
      `${INBOX}/delegate`,
      AuthOrchestrationOperateScope,
      body.pipe(Effect.flatMap(inbox.delegate)),
    ),
    route(
      "POST",
      `${INBOX}/send`,
      AuthOrchestrationOperateScope,
      body.pipe(Effect.flatMap(inbox.send)),
    ),
    route(
      "POST",
      `${INBOX}/upload`,
      AuthOrchestrationOperateScope,
      Effect.all([query, fileBody]).pipe(
        Effect.flatMap(([params, bytes]) => inbox.upload(params, bytes)),
      ),
    ),
    mediaRoute(route, inbox),
    route(
      "GET",
      `${BOTS}/handlers`,
      AuthOrchestrationOperateScope,
      query.pipe(Effect.flatMap(bot.listHandlers)),
    ),
    route(
      "POST",
      `${BOTS}/follow-up`,
      AuthOrchestrationOperateScope,
      body.pipe(
        Effect.flatMap(bot.assignFollowUp),
        Effect.provideService(Inbox.InboxOperations, inbox),
        Effect.catchTags({
          InboxRejection: (error) =>
            error.code === "empty_scope"
              ? Effect.succeed(
                  errorResponse({ status: 422, code: error.code, detail: error.message }),
                )
              : Effect.fail(error),
        }),
      ),
    ),
    route("GET", BOTS, AuthOrchestrationReadScope, bot.listBots()),
    route(
      "POST",
      `${BOTS}/reorder`,
      AuthOrchestrationOperateScope,
      body.pipe(Effect.flatMap(bot.reorderBots)),
    ),
    route(
      "GET",
      `${BOTS}/bot`,
      AuthOrchestrationReadScope,
      query.pipe(
        Effect.flatMap((params) =>
          params.get("view") === "chat" ? bot.readChatView(params) : bot.readBot(params),
        ),
      ),
    ),
    route(
      "GET",
      `${BOTS}/profile`,
      AuthOrchestrationReadScope,
      query.pipe(Effect.flatMap(bot.readProfile)),
    ),
    route(
      "GET",
      `${BOTS}/chat`,
      AuthOrchestrationReadScope,
      query.pipe(Effect.flatMap(bot.readChatPage)),
    ),
    route(
      "POST",
      `${BOTS}/create`,
      AuthOrchestrationOperateScope,
      body.pipe(Effect.flatMap(bot.createBot)),
    ),
    route(
      "POST",
      `${BOTS}/instructions`,
      AuthOrchestrationOperateScope,
      body.pipe(Effect.flatMap(bot.saveInstructions)),
    ),
    route(
      "POST",
      `${BOTS}/delete`,
      AuthOrchestrationOperateScope,
      body.pipe(Effect.flatMap(bot.deleteBot)),
    ),
    route(
      "POST",
      `${BOTS}/send`,
      AuthOrchestrationOperateScope,
      body.pipe(Effect.flatMap(bot.sendMessage)),
    ),
    route(
      "POST",
      `${BOTS}/routine/run`,
      AuthOrchestrationOperateScope,
      body.pipe(Effect.flatMap(bot.runRoutineNow)),
    ),
    route(
      "POST",
      `${BOTS}/routine/remove`,
      AuthOrchestrationOperateScope,
      body.pipe(Effect.flatMap(bot.removeRoutine)),
    ),
    route(
      "POST",
      `${BOTS}/item/reopen`,
      AuthOrchestrationOperateScope,
      body.pipe(Effect.flatMap(bot.reopenItem)),
    ),
    route(
      "POST",
      `${BOTS}/item/done`,
      AuthOrchestrationOperateScope,
      body.pipe(Effect.flatMap(bot.settleItem)),
    ),
    route(
      "POST",
      `${BOTS}/thread/settle`,
      AuthOrchestrationOperateScope,
      body.pipe(Effect.flatMap(bot.settleThread)),
    ),
    route(
      "POST",
      `${BOTS}/stop`,
      AuthOrchestrationOperateScope,
      body.pipe(Effect.flatMap(bot.stopTurn)),
    ),
    route(
      "POST",
      `${BOTS}/chat/cancel`,
      AuthOrchestrationOperateScope,
      body.pipe(Effect.flatMap(bot.cancelWaitingMessage)),
    ),
    route(
      "GET",
      `${BOTS}/file`,
      AuthOrchestrationReadScope,
      query.pipe(Effect.flatMap(bot.readWorkspaceFile)),
    ),
    route(
      "POST",
      `${BOTS}/seen`,
      AuthOrchestrationOperateScope,
      body.pipe(Effect.flatMap(bot.markSeen)),
    ),
    route(
      "POST",
      `${BOTS}/pause`,
      AuthOrchestrationOperateScope,
      body.pipe(Effect.flatMap(bot.setPaused)),
    ),
    route(
      "POST",
      `${BOTS}/settings`,
      AuthOrchestrationOperateScope,
      body.pipe(Effect.flatMap(bot.saveSettings)),
    ),
    route(
      "POST",
      `${BOTS}/thread/handback`,
      AuthOrchestrationOperateScope,
      body.pipe(Effect.flatMap(bot.handBack)),
    ),
    route(
      "POST",
      `${BOTS}/question/answer`,
      AuthOrchestrationOperateScope,
      body.pipe(
        Effect.flatMap(bot.answerQuestion),
        Effect.provideService(Inbox.InboxOperations, inbox),
      ),
    ),
    toolRoute(bot, inbox, runtime, bots, contextFiles),
    HttpRouter.add(
      "POST",
      `${INBOX}/tool`,
      Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest;
        return ok({
          output: yield* inbox.runThreadTool(request.headers["authorization"], yield* body),
        });
      }).pipe(
        Effect.provideService(Artifacts.Artifacts, contextFiles),
        Effect.catchTags({
          ForkRequestError: forkErrorHandlers.ForkRequestError,
          InboxOperationError: forkErrorHandlers.InboxOperationError,
          InboxRejection: forkErrorHandlers.InboxRejection,
          InboxContextError: forkErrorHandlers.InboxContextError,
        }),
      ),
    ),
    eventsRoute(runtime, bots, forges),
    forges === undefined ? Layer.empty : forgeRoutes(route, forges),
  );
};

const makeRoutesLayer = (forges?: ForgeHub["Service"]) =>
  Layer.unwrap(
    Effect.gen(function* () {
      return routes(
        yield* Bots.BotOperations,
        yield* Inbox.InboxOperations,
        yield* InboxRuntime,
        yield* BotRuntime,
        yield* Artifacts.Artifacts,
        forges,
      );
    }),
  ).pipe(Layer.provide(Layer.merge(Inbox.layer, Bots.layer)));

export const routesLayer = makeRoutesLayer();
export const routesWithForgesLayer = Layer.unwrap(Effect.map(ForgeHub, makeRoutesLayer));
