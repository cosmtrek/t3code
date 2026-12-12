// oxlint-disable-next-line effecttsgo/node-builtin-import -- A persistent bidirectional subprocess stream carries JSON-RPC frames.
import * as NodeChildProcess from "node:child_process";
// oxlint-disable-next-line effecttsgo/node-builtin-import -- Spawn validates and resolves paths using native path syntax.
import * as NodePath from "node:path";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

import {
  ForgeError,
  FORGE_PROTOCOL_VERSION,
  methods,
  NotificationFrame,
  RequestFrame,
  ResponseFrame,
  supportsRequest,
  type InitializeResult,
  type ForgeMethod,
} from "./protocol.ts";

type Reply = Effect.Effect<unknown, ForgeError>;
type Listener = (frame: NotificationFrame | undefined) => void;
type Session = {
  readonly identity: object;
  readonly invalidate: () => void;
  readonly request: (method: string, params: unknown) => Reply;
};
type RawTransport = {
  readonly session: () => Effect.Effect<Session, ForgeError>;
  readonly subscribe: (listener: Listener) => () => void;
  readonly diagnostics: () => ReadonlyArray<string>;
};

const decodeNotification = Schema.decodeUnknownExit(NotificationFrame, {
  onExcessProperty: "error",
});
const decodeResponse = Schema.decodeUnknownExit(ResponseFrame, { onExcessProperty: "error" });
const writeRequest = (request: typeof RequestFrame.Type) => JSON.stringify(request) + "\n";

const MAX_FRAME = 8 * 1024 * 1024;
const MAX_DIAGNOSTICS = 20;
const REQUEST_TIMEOUT_MS = 10_000;
const SHUTDOWN_GRACE_MS = 250;

function listeners() {
  const active = new Set<Listener>();
  return {
    subscribe: (listener: Listener) => {
      active.add(listener);
      return () => {
        active.delete(listener);
      };
    },
    notify: (event: NotificationFrame | undefined) => {
      for (const listener of active) listener(event);
    },
  };
}

export const makeStdioTransport = Effect.fn("ForgeTransport.stdio")(function* (
  spec: { readonly command: string; readonly args: ReadonlyArray<string> },
  options?: { readonly timeoutMs?: number },
) {
  let closed = false;
  let active:
    | { readonly session: Session; readonly stop: (graceful?: boolean) => void }
    | undefined;
  let sequence = 0;
  const diagnostics: string[] = [];
  const { subscribe, notify } = listeners();
  const children = new Map<NodeChildProcess.ChildProcessWithoutNullStreams, Promise<void>>();
  const diagnostic = (line: string) => {
    const level =
      /^(?:\[(error|warn(?:ing)?|info|debug)\]|(error|warn(?:ing)?|info|debug):)/iu.exec(line);
    if (line.trim().length === 0) return;
    diagnostics.push(
      level ? `[${(level[1] ?? level[2])?.toLowerCase()}] [redacted]` : "[redacted]",
    );
    if (diagnostics.length > MAX_DIAGNOSTICS) diagnostics.shift();
  };

  const open = () => {
    const child = NodeChildProcess.spawn(spec.command, [...spec.args], {
      cwd: NodePath.dirname(spec.command),
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    });
    children.set(
      child,
      new Promise<void>((resolve) => {
        child.once("close", () => {
          children.delete(child);
          resolve();
        });
      }),
    );
    const pending = new Map<number, (result: Reply) => void>();
    let live = true;
    let output = "";
    let stderr = "";
    const stop = (error: ForgeError, graceful = false) => {
      if (!live) return;
      live = false;
      if (active?.session === session) active = undefined;
      if (graceful) {
        child.stdin.end();
      } else {
        child.stdin.destroy();
        child.kill("SIGKILL");
      }
      for (const complete of pending.values()) complete(Effect.fail(error));
      pending.clear();
      notify(undefined);
    };
    const unavailable = () => stop(new ForgeError({ code: "UNAVAILABLE" }));
    const invalidFrame = () => stop(new ForgeError({ code: "UPSTREAM_ERROR" }));
    const onLine = (line: string) => {
      let value: unknown;
      try {
        value = JSON.parse(line);
      } catch {
        return invalidFrame();
      }
      const event = decodeNotification(value);
      if (Exit.isSuccess(event)) {
        notify(event.value);
        return;
      }
      if (typeof value === "object" && value !== null && "method" in value && !("id" in value))
        return;
      if (typeof value !== "object" || value === null || "result" in value === "error" in value) {
        return invalidFrame();
      }
      const response = decodeResponse(value);
      if (Exit.isFailure(response)) return invalidFrame();
      const { id } = response.value;
      if (typeof id !== "number") return;
      const complete = pending.get(id);
      if (complete === undefined) return;
      pending.delete(id);
      if ("error" in response.value) {
        const error = response.value.error;
        const code =
          error.code === -32601
            ? "UNSUPPORTED"
            : error.code === -32602 || error.code === -32600
              ? "INVALID_ARGUMENT"
              : "UPSTREAM_ERROR";
        complete(Effect.fail(new ForgeError(error.data ?? { code })));
        return;
      }
      complete(Effect.succeed(response.value.result));
    };
    const session: Session = {
      identity: {},
      invalidate: unavailable,
      request: (method, params) =>
        Effect.callback<unknown, ForgeError>((resume) => {
          if (!live) return resume(Effect.fail(new ForgeError({ code: "UNAVAILABLE" })));
          const id = ++sequence;
          const line = writeRequest({ jsonrpc: "2.0", id, method, params });
          if (Buffer.byteLength(line) > MAX_FRAME) {
            return resume(Effect.fail(new ForgeError({ code: "INVALID_ARGUMENT" })));
          }
          pending.set(id, resume);
          child.stdin.write(line, (error) => {
            if (error) unavailable();
          });
          return Effect.sync(() => {
            pending.delete(id);
          });
        }).pipe(
          Effect.timeoutOrElse({
            duration: options?.timeoutMs ?? REQUEST_TIMEOUT_MS,
            orElse: () => Effect.fail(new ForgeError({ code: "DEADLINE_EXCEEDED" })),
          }),
        ),
    };
    child.on("error", unavailable);
    child.on("exit", unavailable);
    child.stdin.on("error", unavailable);
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
      if (!live) return;
      const lines = (output + chunk).split("\n");
      output = lines.pop() ?? "";
      for (const line of lines) {
        if (!live) return;
        if (Buffer.byteLength(line) > MAX_FRAME) return invalidFrame();
        onLine(line);
      }
      if (Buffer.byteLength(output) > MAX_FRAME) invalidFrame();
    });
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => {
      const lines = (stderr + chunk).split("\n");
      stderr = (lines.pop() ?? "").slice(0, 256);
      for (const line of lines) diagnostic(line);
    });
    child.stderr.on("end", () => {
      if (stderr !== "") diagnostic(stderr);
    });
    active = {
      session,
      stop: (graceful) => stop(new ForgeError({ code: "UNAVAILABLE" }), graceful),
    };
    return session;
  };

  const waitForChildren = Effect.promise(() => Promise.all(children.values())).pipe(Effect.asVoid);
  yield* Effect.addFinalizer(() =>
    Effect.sync(() => {
      closed = true;
      active?.stop(true);
    }).pipe(
      Effect.andThen(
        waitForChildren.pipe(
          Effect.timeoutOrElse({
            duration: SHUTDOWN_GRACE_MS,
            orElse: () =>
              Effect.sync(() => {
                for (const child of children.keys()) child.kill("SIGKILL");
              }),
          }),
          Effect.interruptible,
        ),
      ),
      Effect.andThen(waitForChildren),
    ),
  );

  return {
    session: () =>
      Effect.try({
        try: () => {
          if (closed || !NodePath.isAbsolute(spec.command))
            throw new Error("Adapter executable is unavailable.");
          return active?.session ?? open();
        },
        catch: (cause) => new ForgeError({ code: "UNAVAILABLE", cause }),
      }),
    subscribe,
    diagnostics: () => [...diagnostics],
  } satisfies RawTransport;
});

export function makeInProcessTransport(
  handle: (request: typeof RequestFrame.Type, notify: Listener) => Reply,
): RawTransport {
  const { subscribe, notify } = listeners();
  let id = 0;
  const session: Session = {
    identity: {},
    invalidate: () => undefined,
    request: (method, params) =>
      Effect.suspend(() => handle({ jsonrpc: "2.0", id: ++id, method, params }, notify)).pipe(
        Effect.timeoutOrElse({
          duration: REQUEST_TIMEOUT_MS,
          orElse: () => Effect.fail(new ForgeError({ code: "DEADLINE_EXCEEDED" })),
        }),
      ),
  };
  return { session: () => Effect.succeed(session), subscribe, diagnostics: () => [] };
}

function invoke<P, R>(session: Session, method: ForgeMethod<P, R>, input: P) {
  return method.decodeParams(input).pipe(
    Effect.mapError((cause) => new ForgeError({ code: "INVALID_ARGUMENT", cause })),
    Effect.flatMap((params) => session.request(method.name, params)),
    Effect.flatMap((value) =>
      method
        .decodeResult(value)
        .pipe(Effect.mapError((cause) => new ForgeError({ code: "UPSTREAM_ERROR", cause }))),
    ),
  );
}

export const makeForgeConnection = Effect.fn("ForgeTransport.connect")(function* (
  instanceId: string,
  transport: RawTransport,
  onInitialize: (handshake: InitializeResult) => Effect.Effect<void, ForgeError> = () =>
    Effect.void,
) {
  const lock = yield* Semaphore.make(1);
  let open = true;
  yield* Effect.addFinalizer(() =>
    Effect.sync(() => {
      open = false;
    }),
  );
  let current:
    | {
        readonly identity: object;
        readonly initialize: Effect.Effect<InitializeResult, ForgeError>;
      }
    | undefined;
  const connected = Effect.fn("ForgeTransport.initialize")(
    function* () {
      if (!open) return yield* new ForgeError({ code: "UNAVAILABLE" });
      const session = yield* transport.session();
      if (current?.identity !== session.identity) {
        const initialize = yield* Effect.cached(
          invoke(session, methods.initialize, {
            instanceId,
            protocol: FORGE_PROTOCOL_VERSION,
          }).pipe(
            Effect.flatMap((reply) =>
              reply.descriptor.instanceId === instanceId
                ? onInitialize(reply).pipe(Effect.as(reply))
                : Effect.fail(new ForgeError({ code: "UPSTREAM_ERROR" })),
            ),
            Effect.tapError(() =>
              Effect.sync(() => {
                if (current?.identity === session.identity) current = undefined;
                session.invalidate();
              }),
            ),
          ),
        );
        current = { identity: session.identity, initialize };
      }
      const handshake = yield* current.initialize;
      return { session, handshake };
    },
    (effect) => lock.withPermit(effect),
  );
  return {
    initialize: () => connected().pipe(Effect.map(({ handshake }) => handshake)),
    call: <P, R>(method: ForgeMethod<P, R>, params: NoInfer<P>) =>
      connected().pipe(
        Effect.flatMap(({ session, handshake }) =>
          supportsRequest(method.name, handshake)
            ? invoke(session, method, params)
            : Effect.fail(new ForgeError({ code: "UNSUPPORTED" })),
        ),
      ),
    subscribe: transport.subscribe,
    diagnostics: transport.diagnostics,
  };
});
export type ForgeConnection = Effect.Success<ReturnType<typeof makeForgeConnection>>;
