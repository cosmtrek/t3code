import { expect, it } from "@effect/vitest";
import { externalForgeKind } from "@t3tools/fork-client/forges";
import * as SourceControlRateLimit from "@t3tools/source-control-core/server/SourceControlRateLimit";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as TestSourceControlHost from "@t3tools/source-control-testing/TestSourceControlHost";
import * as FeatureFlags from "@t3tools/shared/FeatureFlags";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as PlatformError from "effect/PlatformError";

import { ServerSettingsService } from "../../serverSettings.ts";
import * as BuiltInDrivers from "../../sourceControl/builtInDrivers.ts";
import { sourceControlDefinitions } from "../../sourceControl/sourceControlDefinitions.ts";
import { makeForgeHub, type ForgeEvent } from "./hub.ts";

import initializeFixture from "./fixtures/initialize.json" with { type: "json" };
import { makeInProcessTransport } from "./transport.ts";

const hubLayers = Layer.mergeAll(Path.layer, NodeCrypto.layer, TestSourceControlHost.layer());
const stdio = {
  id: "fixture",
  kind: "stdio",
  enabled: true,
  command: "/fixture/adapter",
  args: [],
} as const;
const configFile = (entry: Omit<typeof stdio, "enabled"> & { readonly enabled: boolean }) => {
  const content = JSON.stringify({ version: 1, forges: [entry] });
  return FileSystem.layerNoop({ readFileString: () => Effect.succeed(content) });
};

it.effect("does not create a transport for Test under a provider policy lock", () =>
  Effect.gen(function* () {
    let created = 0;
    const hub = yield* makeForgeHub({
      configPath: "/fixture/forges.json",
      registryScope: "locked-test",
      makeTransport: () =>
        Effect.sync(() => {
          created += 1;
          return makeInProcessTransport(() => Effect.die("Locked Test launched the adapter."));
        }),
    });
    expect(yield* hub.test("fixture").pipe(Effect.flip)).toMatchObject({ reason: "managed" });
    expect(created).toBe(0);
    expect((yield* hub.list()).forges.find(({ forge }) => forge.id === "fixture")?.status).toBe(
      "disabled",
    );
  }).pipe(
    Effect.provide(
      Layer.mergeAll(
        hubLayers,
        configFile({ ...stdio, enabled: false }),
        ServerSettingsService.layerTest(
          {},
          { organization: "Example", lockedSettings: ["providerInstances"] },
        ),
      ),
    ),
  ),
);

it.effect("starts the Hub before a saved adapter returns its first handshake", () =>
  Effect.gen(function* () {
    const entered = yield* Deferred.make<void>();
    const release = yield* Deferred.make<void>();
    const published = yield* Deferred.make<ForgeEvent>();
    const hub = yield* makeForgeHub({
      configPath: "/fixture/forges.json",
      registryScope: "background-test",
      makeTransport: () =>
        Effect.succeed(
          makeInProcessTransport(() =>
            Deferred.succeed(entered, undefined).pipe(
              Effect.andThen(Deferred.await(release)),
              Effect.as(initializeFixture),
            ),
          ),
        ),
    });
    yield* Deferred.await(entered);
    const unsubscribe = hub.subscribe((event) => {
      Deferred.doneUnsafe(published, Effect.succeed(event));
    });
    yield* Effect.addFinalizer(() => Effect.sync(unsubscribe));
    expect((yield* hub.list()).forges.find(({ forge }) => forge.id === "fixture")?.status).toBe(
      "connecting",
    );
    expect(yield* hub.descriptors()).toEqual([]);
    yield* Deferred.succeed(release, undefined);
    expect(yield* Deferred.await(published)).toEqual({ type: "forges" });
    expect(yield* hub.descriptors()).toMatchObject([{ instanceId: "fixture" }]);
    expect((yield* hub.list()).forges.find(({ forge }) => forge.id === "fixture")?.status).toBe(
      "ready",
    );
  }).pipe(
    Effect.provide(Layer.mergeAll(hubLayers, configFile(stdio), ServerSettingsService.layerTest())),
  ),
);

it.effect(
  "publishes enabled drivers to pre-existing registries and unregisters them on Scope close",
  () =>
    Effect.gen(function* () {
      const files = new Map<string, string>();
      const fs = FileSystem.makeNoop({
        readFileString: (path) => {
          const text = files.get(path);
          return text === undefined
            ? Effect.fail(
                PlatformError.systemError({
                  _tag: "NotFound",
                  module: "FileSystem",
                  method: "readFileString",
                }),
              )
            : Effect.succeed(text);
        },
        makeDirectory: () => Effect.void,
        makeTempDirectoryScoped: () => Effect.succeed("/fixture/forges/staging"),
        writeFileString: (path, value) =>
          Effect.sync(() => {
            files.set(path, value);
          }),
        rename: (from, to) =>
          Effect.sync(() => {
            const next = files.get(from);
            if (next === undefined) throw new Error("Missing staged configuration");
            files.set(to, next);
            files.delete(from);
          }),
      });
      const makeDrivers = BuiltInDrivers.make.pipe(
        Effect.provideService(FileSystem.FileSystem, fs),
      );
      const drivers = yield* makeDrivers;
      const otherDrivers = yield* makeDrivers;
      const kind = externalForgeKind("example");
      const events: ForgeEvent[] = [];
      const configPath = "/fixture/forges/forges.json";
      expect(drivers.kinds).not.toContain(kind);
      yield* Effect.scoped(
        Effect.gen(function* () {
          const hub = yield* makeForgeHub({ configPath, registryScope: "test" }).pipe(
            Effect.provideService(FileSystem.FileSystem, fs),
          );
          const unlisten = hub.subscribe((event) => events.push(event));
          expect(yield* hub.descriptors()).toEqual([]);
          const result = yield* hub.save({ enabled: true, id: "example", kind: "example" }, false);
          expect(result.status).toBe("ready");
          const tested = yield* hub.test("example");
          expect(tested).toMatchObject({
            ok: true,
            descriptor: { label: "Example Forge", webAuthorities: ["forge.example.com"] },
            capabilities: expect.arrayContaining(["changeRequests.read", "issues.read"]),
            steps: [
              { id: "initialize", status: "passed" },
              { id: "auth", status: "passed" },
              { id: "capabilities", status: "passed" },
            ],
          });
          expect((yield* hub.list()).forges[0]?.probe).toEqual(tested);
          expect((yield* hub.descriptors())[0]).not.toHaveProperty("steps");
          expect(drivers.kinds).toContain(kind);
          const driver = yield* drivers.get(kind);
          expect(driver?.issues?.kind).toBe("ext-example");
          expect(yield* otherDrivers.get(kind)).toBe(driver);
          expect(drivers.loaded()).toContain(driver);
          expect(events).toContainEqual({ type: "forges" });
          expect(yield* hub.descriptors()).toMatchObject([{ instanceId: "example" }]);
          expect(
            sourceControlDefinitions.recognizeRemote("git@git.example.com:sample/tools.git")?.kind,
          ).toBe(kind);
          expect(files.get(configPath)).toContain('"enabled":true');
          unlisten();
        }),
      );
      expect(drivers.kinds).not.toContain(kind);
      expect(yield* drivers.get(kind)).toBeNull();
      expect(drivers.loaded()).toEqual([]);
    }).pipe(
      Effect.provide(
        Layer.mergeAll(
          Path.layer,
          NodeCrypto.layer,
          FetchHttpClient.layer,
          SourceControlRateLimit.layer,
          TestSourceControlHost.layer(),
          ServerSettingsService.layerTest(),
          FeatureFlags.layerTest(),
        ),
      ),
    ),
);
