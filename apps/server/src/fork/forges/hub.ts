import type {
  ForgeCheckStep,
  ForgeProbeDetails,
  ForgeProbeResult,
} from "@t3tools/fork-client/forges/admin";
import {
  buildExternalSourceControlDefinition,
  type ForgeClientDescriptor,
} from "@t3tools/fork-client/forges";
import { SourceControlHost } from "@t3tools/source-control-core/server/SourceControlHost";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Result from "effect/Result";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";

import { ServerConfig } from "../../config.ts";
import { ServerSettingsService } from "../../serverSettings.ts";
import { registerExternalDrivers } from "../../sourceControl/builtInDrivers.ts";
import {
  ForgeConfigError,
  DEFAULT_FORGE_FILE,
  readForgeConfig,
  writeForgeConfig,
  type ForgeConfigEntry,
  type ForgeSimulation,
} from "./config.ts";
import { makeExternalForgeDriver } from "./driver.ts";
import { makeExampleForge } from "./exampleForge.ts";
import { ForgeError, methods, type InitializeResult, type ForgeCapabilities } from "./protocol.ts";
import {
  makeForgeConnection,
  makeStdioTransport,
  type makeInProcessTransport,
  type ForgeConnection,
} from "./transport.ts";

export type ForgeEvent = { readonly type: "forges" };

const handshakeKey = (reply: InitializeResult) =>
  JSON.stringify([reply.descriptor, reply.capabilities, reply.viewer?.login ?? null]);

function enabledCapabilities(capabilities: ForgeCapabilities) {
  return Object.entries(capabilities).flatMap(([group, features]: [string, object]) =>
    Object.entries(features).flatMap(([feature, status]: [string, unknown]) =>
      status === "supported" ? [`${group}.${feature}`] : [],
    ),
  );
}

function initialProbeDetails(handshake: InitializeResult): Omit<ForgeProbeDetails, "diagnostics"> {
  return {
    descriptor: handshake.descriptor,
    capabilities: enabledCapabilities(handshake.capabilities),
    steps: [
      { id: "initialize", status: "passed" },
      handshake.viewer === null
        ? {
            id: "auth",
            status: "unchecked",
            detail: "The adapter did not report a signed-in account.",
          }
        : { id: "auth", status: "passed" },
      { id: "capabilities", status: "unchecked" },
    ],
  };
}

export const makeForgeHub = Effect.fn("ForgeHub.make")(function* (options: {
  readonly configPath: string;
  readonly registryScope: string;
  readonly makeTransport?: (
    entry: Extract<ForgeConfigEntry, { readonly kind: "stdio" }>,
  ) => Effect.Effect<ReturnType<typeof makeInProcessTransport>, never, Scope.Scope>;
}) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const settings = yield* ServerSettingsService;
  const { git } = yield* SourceControlHost;
  const random = yield* SecureRandom.SecureRandom;
  const scope = yield* Effect.scope;
  const writes = yield* Semaphore.make(1);
  const registration = registerExternalDrivers(options.registryScope);
  const example = makeExampleForge();
  const listeners = new Set<(event: ForgeEvent) => void>();
  const probes = new Map<string, ForgeProbeDetails>();
  const runtimes = new Map<
    string,
    {
      readonly scope: Scope.Closeable;
      readonly connection: ForgeConnection;
      handshake?: InitializeResult | undefined;
      error?: ForgeError["code"] | undefined;
      fingerprint?: string | undefined;
      driver?: ReturnType<typeof makeExternalForgeDriver> | undefined;
      definition?: ReturnType<typeof buildExternalSourceControlDefinition> | undefined;
    }
  >();
  const file = yield* readForgeConfig(options.configPath).pipe(Effect.result);
  let config = Result.isSuccess(file) ? file.success : DEFAULT_FORGE_FILE;
  let storageError = Result.isFailure(file) ? file.failure : undefined;
  let active = true;

  const emit = () => {
    for (const listener of listeners) listener({ type: "forges" });
  };
  const publish = () => {
    if (!active) return;
    registration.update(
      [...runtimes.values()].flatMap(({ driver, definition }) =>
        driver && definition ? [{ instance: driver, definition }] : [],
      ),
    );
    emit();
  };
  yield* Effect.addFinalizer(() =>
    Effect.sync(() => {
      active = false;
      registration.clear();
      listeners.clear();
    }),
  );

  const createConnection = Effect.fn("ForgeHub.connection")(function* (
    entry: ForgeConfigEntry,
    onInitialize?: (reply: InitializeResult) => Effect.Effect<void, ForgeError>,
  ) {
    const transport =
      entry.kind === "example"
        ? example.transport
        : yield* (options.makeTransport ?? makeStdioTransport)(entry);
    return yield* makeForgeConnection(entry.id, transport, onInitialize);
  });

  const prepare = Effect.fn("ForgeHub.prepare")(function* (entry: ForgeConfigEntry) {
    const childScope = yield* Scope.fork(scope);
    const connection: ForgeConnection = yield* createConnection(entry, (reply) =>
      Effect.try({
        try: () => {
          const runtime = runtimes.get(entry.id);
          if (!active || runtime?.scope !== childScope) return;
          const attestation = handshakeKey(reply);
          const changed = runtime.fingerprint !== attestation;
          const recovered = runtime.error !== undefined;
          runtime.handshake = reply;
          if (changed) probes.delete(entry.id);
          runtime.error = undefined;
          if (changed) {
            const descriptor =
              reply.capabilities.changeRequests.act === "supported"
                ? reply.descriptor
                : { ...reply.descriptor, actions: [] };
            const definition = buildExternalSourceControlDefinition(descriptor);
            runtime.definition = definition;
            runtime.driver = makeExternalForgeDriver(
              connection,
              reply,
              definition,
              fs,
              git,
              random.uuidV4(),
            );
            runtime.fingerprint = attestation;
            publish();
          } else if (recovered) {
            emit();
          }
        },
        catch: (cause) => new ForgeError({ code: "UPSTREAM_ERROR", cause }),
      }),
    ).pipe(Scope.provide(childScope));
    const current = {
      scope: childScope,
      connection,
      error: undefined as ForgeError["code"] | undefined,
    };
    runtimes.set(entry.id, current);
    const unsubscribe = connection.subscribe((event) => {
      if (event !== undefined || runtimes.get(entry.id) !== current) return;
      current.error = "UNAVAILABLE";
      emit();
    });
    yield* Effect.addFinalizer(() => Effect.sync(unsubscribe)).pipe(Scope.provide(childScope));
    return connection.initialize().pipe(
      Effect.interruptible,
      Effect.catch((error) =>
        Effect.sync(() => {
          const runtime = runtimes.get(entry.id);
          if (runtime?.scope === childScope) {
            runtime.error = error.code;
            emit();
          }
        }),
      ),
      Effect.forkIn(childScope),
      Effect.flatMap(Fiber.await),
      Effect.asVoid,
    );
  });

  const stop = Effect.fn("ForgeHub.stop")(function* (id: string) {
    const runtime = runtimes.get(id);
    if (runtime === undefined) return;
    runtimes.delete(id);
    publish();
    yield* Scope.close(runtime.scope, Exit.void);
  });

  const managed = Effect.suspend(() =>
    settings.managedPolicy?.lockedSettings.includes("providerInstances") === true
      ? Effect.fail(new ForgeConfigError({ reason: "managed" }))
      : Effect.void,
  );
  const persist = (entries: ReadonlyArray<ForgeConfigEntry>) =>
    writeForgeConfig(options.configPath, { version: 1, forges: entries }).pipe(
      Effect.provideService(FileSystem.FileSystem, fs),
      Effect.provideService(Path.Path, path),
      Effect.tap(() =>
        Effect.sync(() => {
          config = { version: 1, forges: entries };
          storageError = undefined;
        }),
      ),
    );
  const requireStorage = Effect.suspend(() =>
    storageError ? Effect.fail(storageError) : Effect.void,
  );
  const lookup = (id: string) =>
    Effect.suspend(() => {
      const entry = config.forges.find((item) => item.id === id);
      return entry === undefined
        ? Effect.fail(new ForgeConfigError({ reason: "not-found" }))
        : Effect.succeed(entry);
    });
  const record = (entry: ForgeConfigEntry) => {
    const runtime = runtimes.get(entry.id);
    return {
      forge: entry,
      status: !entry.enabled
        ? "disabled"
        : runtime?.error !== undefined
          ? "unavailable"
          : runtime?.handshake === undefined
            ? "connecting"
            : "ready",
      error: runtime?.error ?? null,
      adapterVersion: runtime?.handshake?.adapterVersion ?? null,
      diagnostics: runtime?.connection.diagnostics() ?? [],
      simulation: entry.kind === "example" ? example.simulation() : null,
      probe:
        probes.get(entry.id) ??
        (runtime?.handshake
          ? {
              ...initialProbeDetails(runtime.handshake),
              diagnostics: runtime.connection.diagnostics(),
            }
          : null),
    };
  };
  const probeConnection = Effect.fn("ForgeHub.probeConnection")(function* (
    connection: ForgeConnection,
  ) {
    const initialized = yield* connection.initialize().pipe(Effect.result);
    const diagnostics = connection.diagnostics;
    if (Result.isFailure(initialized)) {
      const code = initialized.failure.code;
      return {
        ok: false,
        code,
        descriptor: null,
        capabilities: [],
        diagnostics: diagnostics(),
        steps: [
          { id: "initialize", status: "failed", detail: code },
          { id: "auth", status: code === "UNAUTHENTICATED" ? "failed" : "unchecked" },
          { id: "capabilities", status: "unchecked" },
        ],
      } satisfies ForgeProbeResult;
    }
    const details = initialProbeDetails(initialized.success);
    const checked = yield* connection.call(methods.capabilities, {}).pipe(Effect.result);
    const finalStep: ForgeCheckStep = Result.isSuccess(checked)
      ? { id: "capabilities", status: "passed" }
      : { id: "capabilities", status: "failed", detail: checked.failure.code };
    const authStep: ForgeCheckStep | undefined =
      Result.isFailure(checked) && checked.failure.code === "UNAUTHENTICATED"
        ? { id: "auth", status: "failed", detail: checked.failure.code }
        : undefined;
    const report = {
      ...details,
      steps: [
        ...details.steps
          .slice(0, 2)
          .map((step) => (step.id === "auth" ? (authStep ?? step) : step)),
        finalStep,
      ],
      diagnostics: diagnostics(),
    };
    return Result.isSuccess(checked)
      ? ({
          ...report,
          ok: true,
          adapterVersion: initialized.success.adapterVersion,
          capabilities: enabledCapabilities(checked.success),
        } satisfies ForgeProbeResult)
      : ({ ...report, ok: false, code: checked.failure.code } satisfies ForgeProbeResult);
  });
  const initialHandshakes = yield* Effect.forEach(
    config.forges.filter((entry) => entry.enabled),
    prepare,
  );
  yield* Effect.all(initialHandshakes, { concurrency: 4, discard: true }).pipe(Effect.forkScoped);

  return {
    list: () =>
      Effect.sync(() => ({
        forges: config.forges.map(record),
        configError: storageError?.reason ?? null,
      })),
    descriptors: () =>
      Effect.sync(() =>
        [...runtimes.values()].flatMap(({ handshake, definition }): ForgeClientDescriptor[] =>
          handshake && definition
            ? [{ ...handshake.descriptor, actions: [...definition.changeRequestActions] }]
            : [],
        ),
      ),
    subscribe: (listener: (event: ForgeEvent) => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    save: Effect.fn("ForgeHub.save")(
      function* (entry: ForgeConfigEntry, create: boolean) {
        yield* managed;
        yield* requireStorage;
        const existing = config.forges.find((item) => item.id === entry.id);
        if (create && existing !== undefined)
          return yield* new ForgeConfigError({ reason: "conflict" });
        if (!create && existing === undefined)
          return yield* new ForgeConfigError({ reason: "not-found" });
        const entries =
          existing === undefined
            ? [...config.forges, entry]
            : config.forges.map((item) => (item.id === entry.id ? entry : item));
        yield* persist(entries);
        probes.delete(entry.id);
        yield* stop(entry.id);
        emit();
        if (entry.enabled) yield* Effect.flatten(prepare(entry));
        return record(entry);
      },
      (effect) => writes.withPermit(Effect.uninterruptible(effect)),
    ),
    remove: Effect.fn("ForgeHub.remove")(
      function* (id: string) {
        yield* managed;
        yield* requireStorage;
        if (id === "example") return yield* new ForgeConfigError({ reason: "invalid" });
        yield* lookup(id);
        yield* persist(config.forges.filter((entry) => entry.id !== id));
        probes.delete(id);
        yield* stop(id);
        emit();
        return { removed: true };
      },
      (effect) => writes.withPermit(Effect.uninterruptible(effect)),
    ),
    probe: Effect.fn("ForgeHub.probe")(function* (entry: ForgeConfigEntry) {
      yield* managed;
      const connection = yield* createConnection(entry);
      return yield* probeConnection(connection);
    }, Effect.scoped),
    test: Effect.fn("ForgeHub.test")(function* (id: string) {
      yield* managed;
      const entry = yield* lookup(id);
      const runtime = runtimes.get(id);
      const connection = runtime?.connection ?? (yield* createConnection(entry));
      const result = yield* probeConnection(connection);
      if (config.forges.find((item) => item.id === id) === entry) {
        probes.set(id, result);
        if (runtime !== undefined) runtime.error = result.ok ? undefined : result.code;
        emit();
      }
      return result;
    }, Effect.scoped),
    simulate: (state: ForgeSimulation) =>
      managed.pipe(
        Effect.andThen(
          Effect.sync(() => {
            example.simulate(state);
            emit();
            return { state };
          }),
        ),
      ),
  };
});

export class ForgeHub extends Context.Service<
  ForgeHub,
  Effect.Success<ReturnType<typeof makeForgeHub>>
>()("t3/fork/forges/hub/ForgeHub") {}

export const layer = Layer.effect(
  ForgeHub,
  Effect.gen(function* () {
    const config = yield* ServerConfig;
    const path = yield* Path.Path;
    return yield* makeForgeHub({
      configPath: path.join(config.stateDir, "forges", "forges.json"),
      registryScope: "server",
    });
  }),
);
