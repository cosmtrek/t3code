import * as DateTime from "effect/DateTime";
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import { isUiRevision, serializeUiState, type ForkUiStateEvent } from "@t3tools/fork-client/ui";
import {
  HTML_RENDER_ESCAPE_SCRIPT,
  HTML_RENDER_FULLSCREEN_PARAM,
  HTML_RENDER_SELECTION_PARAM,
  HTML_RENDER_SELECTION_SCRIPT,
} from "@t3tools/shared/htmlRender";
import * as Clock from "effect/Clock";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as HttpServerRespondable from "effect/http/HttpServerRespondable";
import { resolveAttachmentRelativePath } from "../attachmentPaths.ts";
import { parseAttachmentFileExtension } from "../attachmentStore.ts";
import { ServerConfig } from "../config.ts";
import { ThreadManagementService } from "../orchestration-v2/ThreadManagementService.ts";
import { injectWidgetDocument, SANDBOX_V2_HEADERS, UI_NO_STORE } from "./ui/document.ts";
import { ForkUiRuntime } from "./ui/runtime.ts";
import { UiStore } from "./ui/store.ts";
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
import { resolveThreadOrigin } from "./threadOrigin.ts";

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

const UI_WIDGETS = `${FORK_ROUTE_PREFIX}/ui/widgets`;

const uiError = (status: number, code: string, message: string) =>
  HttpServerResponse.jsonUnsafe({ code, message }, { status, headers: UI_NO_STORE });

const widgetMissing = () => uiError(404, "not_found", "Widget not found.");
const documentUnauthorized = () =>
  uiError(401, "unauthorized", "Invalid or expired document access.");

const findUiWidget = Effect.fn("Fork.findUiWidget")(function* (widgetId: string) {
  const store = yield* UiStore;
  const widget = yield* store.get(widgetId);
  if (widget?.sandboxVersion !== 2) return null;
  if (widget.scopeKind === "bot") {
    const bots = yield* BotRuntime;
    if ((yield* (yield* bots.store).getBot(widget.scopeId)) === null) return null;
  } else if (widget.scopeKind === "thread") {
    const threads = yield* ThreadManagementService;
    if ((yield* threads.getThreadShell(ThreadId.make(widget.scopeId))) === null) return null;
  } else {
    return null;
  }
  return widget;
});

const isForkRequestError = Schema.is(ForkRequestError);

const uiResponses = <E, R>(effect: Effect.Effect<HttpServerResponse.HttpServerResponse, E, R>) =>
  effect.pipe(
    Effect.catch((error) => {
      if (isForkRequestError(error))
        return Effect.succeed(uiError(error.status, error.code, error.detail));
      if (HttpServerRespondable.isRespondable(error)) {
        return HttpServerRespondable.toResponse(error).pipe(
          Effect.map(HttpServerResponse.setHeaders(UI_NO_STORE)),
        );
      }
      return Effect.succeed(uiError(500, "internal", "Widget unavailable."));
    }),
  );

const uiRoutesBase = Layer.mergeAll(
  HttpRouter.add(
    "GET",
    `${UI_WIDGETS}/:widgetId/document`,
    Effect.gen(function* () {
      const params = yield* query;
      const { widgetId = "" } = yield* HttpRouter.params;
      const request = yield* HttpServerRequest.HttpServerRequest;
      const runtime = yield* ForkUiRuntime;
      const token = params.get("t3ui-doc-token");
      if (params.has("wsTicket")) return documentUnauthorized();
      const grant =
        token === null ? null : runtime.verify(token, widgetId, yield* Clock.currentTimeMillis);
      if (token !== null && !grant) return documentUnauthorized();
      if (token === null) yield* authenticateMediaRequest(AuthOrchestrationReadScope);
      const widget = yield* findUiWidget(widgetId);
      if (
        !widget ||
        (grant && (grant.scopeKind !== widget.scopeKind || grant.scopeId !== widget.scopeId))
      ) {
        return widgetMissing();
      }
      const { attachmentsDir } = yield* ServerConfig;
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      if (parseAttachmentFileExtension(widget.attachmentId) !== "html") return widgetMissing();
      const filePath = resolveAttachmentRelativePath({
        attachmentsDir,
        relativePath: `${widget.attachmentId}.html`,
      });
      if (!filePath) return widgetMissing();
      const actualPath = yield* fs.realPath(filePath).pipe(Effect.orElseSucceed(() => null));
      if (actualPath === null) return widgetMissing();
      const root = yield* fs.realPath(attachmentsDir);
      if (
        path.dirname(actualPath) !== root ||
        path.basename(actualPath) !== `${widget.attachmentId}.html`
      )
        return widgetMissing();
      const info = yield* fs.stat(actualPath).pipe(Effect.orElseSucceed(() => null));
      if (info?.type !== "File") return widgetMissing();
      const headers = { ...SANDBOX_V2_HEADERS, "X-Content-Type-Options": "nosniff" };
      if (request.method === "HEAD")
        return HttpServerResponse.empty({
          status: 200,
          headers: { ...headers, "Content-Type": "text/html; charset=utf-8" },
        });
      const html = yield* fs.readFileString(actualPath);
      return HttpServerResponse.text(
        injectWidgetDocument(html, widget) +
          (params.has(HTML_RENDER_FULLSCREEN_PARAM) ? HTML_RENDER_ESCAPE_SCRIPT : "") +
          (params.has(HTML_RENDER_SELECTION_PARAM) ? HTML_RENDER_SELECTION_SCRIPT : ""),
        { contentType: "text/html; charset=utf-8", headers },
      );
    }).pipe(uiResponses),
  ),
  HttpRouter.add(
    "POST",
    `${UI_WIDGETS}/:widgetId/document-token`,
    Effect.gen(function* () {
      yield* authenticateMediaRequest(AuthOrchestrationReadScope);
      const { widgetId = "" } = yield* HttpRouter.params;
      const widget = yield* findUiWidget(widgetId);
      if (!widget) return widgetMissing();
      const runtime = yield* ForkUiRuntime;
      return HttpServerResponse.jsonUnsafe(runtime.mint(widget, yield* Clock.currentTimeMillis), {
        headers: UI_NO_STORE,
      });
    }).pipe(uiResponses),
  ),
  HttpRouter.add(
    "GET",
    `${UI_WIDGETS}/:widgetId/state`,
    Effect.gen(function* () {
      yield* authenticateMediaRequest(AuthOrchestrationReadScope);
      const { widgetId = "" } = yield* HttpRouter.params;
      const widget = yield* findUiWidget(widgetId);
      return widget
        ? yield* HttpServerResponse.json(widget, { headers: UI_NO_STORE })
        : widgetMissing();
    }).pipe(uiResponses),
  ),
  HttpRouter.add(
    "POST",
    `${UI_WIDGETS}/:widgetId/state`,
    Effect.gen(function* () {
      yield* authenticateMediaRequest(AuthOrchestrationOperateScope);
      const { widgetId = "" } = yield* HttpRouter.params;
      const body = yield* (yield* HttpServerRequest.HttpServerRequest).json.pipe(
        Effect.provideService(HttpIncomingMessage.MaxBodySize, ByteSize.bytes(96 * 1024)),
        Effect.mapError((cause) =>
          cause.reason._tag === "RequestParseError" && cause.reason.reason === "BodyTooLarge"
            ? new ForkRequestError({
                status: 413,
                code: "body_too_large",
                detail: "The request body exceeds 96 KiB.",
              })
            : new ForkRequestError({ status: 400, code: "bad_request", detail: "Send JSON." }),
        ),
      );
      if (
        typeof body !== "object" ||
        body === null ||
        Array.isArray(body) ||
        !Object.hasOwn(body, "state")
      ) {
        return uiError(400, "bad_request", "Send state and a non-negative baseRevision.");
      }
      const baseRevision: unknown = Reflect.get(body, "baseRevision");
      if (!isUiRevision(baseRevision))
        return uiError(400, "bad_request", "Send a non-negative integer baseRevision.");
      const serialized = yield* Effect.try({
        try: () => serializeUiState(Reflect.get(body, "state")),
        catch: (error) =>
          new ForkRequestError({
            status: error instanceof RangeError ? 413 : 400,
            code: error instanceof RangeError ? "state_too_large" : "bad_request",
            detail:
              error instanceof RangeError
                ? "Widget state exceeds 64 KiB."
                : "Widget state must be JSON.",
          }),
      }).pipe(Effect.result);
      if (serialized._tag === "Failure") return yield* serialized.failure;
      const widget = yield* findUiWidget(widgetId);
      if (!widget) return widgetMissing();
      const store = yield* UiStore;
      const runtime = yield* ForkUiRuntime;
      const at = DateTime.formatIso(yield* DateTime.now);
      return yield* Effect.uninterruptible(
        Effect.gen(function* () {
          const saved = yield* store.save(widgetId, baseRevision, serialized.success, at);
          if (!saved)
            return (yield* store.get(widgetId)) === null
              ? widgetMissing()
              : uiError(409, "conflict", "Widget state has changed.");
          const { revision, hasState, state, updatedAt, scopeKind, scopeId } = saved;
          runtime.publish({ type: "ui-state", widgetId, scopeKind, scopeId, revision, updatedAt });
          return yield* HttpServerResponse.json(
            { widgetId, revision, hasState, state, updatedAt },
            { headers: UI_NO_STORE },
          );
        }),
      );
    }).pipe(uiResponses),
  ),
);

export const uiRoutes = Layer.unwrap(
  Effect.gen(function* () {
    const ui = yield* ForkUiRuntime;
    const store = yield* UiStore;
    const bots = yield* BotRuntime;
    return uiRoutesBase.pipe(
      HttpRouter.provideRequest(
        Layer.mergeAll(
          Layer.succeed(ForkUiRuntime, ui),
          Layer.succeed(UiStore, store),
          Layer.succeed(BotRuntime, bots),
        ),
      ),
    );
  }),
);

/** One stream for every fork view: inbox and channel changes, and which bot changed. */
const eventsRoute = (
  runtime: InboxRuntimeShape,
  bots: BotRuntime["Service"],
  forges?: ForgeHub["Service"],
  ui?: ForkUiRuntime["Service"],
) =>
  HttpRouter.add(
    "GET",
    `${INBOX}/events`,
    Effect.gen(function* () {
      yield* authenticateMediaRequest(AuthOrchestrationReadScope);
      const events = Stream.callback<HubEvent | BotEvent | ForgeEvent | ForkUiStateEvent>((queue) =>
        Effect.acquireRelease(
          Effect.gen(function* () {
            const offer = (event: HubEvent | BotEvent | ForgeEvent | ForkUiStateEvent) =>
              Queue.offerUnsafe(queue, event);
            const stopInbox = yield* runtime.subscribe(offer);
            const stopBots = bots.subscribe(offer);
            const stopForges = forges?.subscribe(offer);
            const stopUi = ui?.subscribe(offer);
            if (forges !== undefined) offer({ type: "forges" });
            return stopInbox.pipe(
              Effect.andThen(
                Effect.sync(() => {
                  stopBots();
                  stopForges?.();
                  stopUi?.();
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
  ui?: ForkUiRuntime["Service"],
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
      "GET",
      `${BOTS}/continue-options`,
      AuthOrchestrationReadScope,
      query.pipe(Effect.flatMap(bot.continueOptions)),
    ),
    route(
      "POST",
      `${BOTS}/continue-in-thread`,
      AuthOrchestrationOperateScope,
      body.pipe(Effect.flatMap(bot.continueInThread)),
    ),
    route(
      "GET",
      `${FORK_ROUTE_PREFIX}/thread-origin`,
      AuthOrchestrationReadScope,
      query.pipe(
        Effect.flatMap(
          Effect.fnUntraced(function* (params) {
            const threadId = params.get("threadId")?.trim();
            if (!threadId) {
              return yield* new ForkRequestError({
                status: 400,
                code: "bad_request",
                detail: "Name a thread.",
              });
            }
            return yield* resolveThreadOrigin(threadId);
          }),
        ),
      ),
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
    eventsRoute(runtime, bots, forges, ui),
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
        Option.getOrUndefined(yield* Effect.serviceOption(ForkUiRuntime)),
      );
    }),
  ).pipe(Layer.provide(Layer.merge(Inbox.layer, Bots.layer)));

export const routesLayer = makeRoutesLayer();
export const routesWithForgesLayer = Layer.unwrap(Effect.map(ForgeHub, makeRoutesLayer));
