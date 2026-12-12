// oxlint-disable-next-line effecttsgo/node-builtin-import -- Executable paths must be absolute in the server's native syntax.
import * as NodePath from "node:path";
import { ForgeInstanceId } from "@t3tools/fork-client/forges";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

const base = { id: ForgeInstanceId, enabled: Schema.Boolean };
const Example = Schema.Struct({
  ...base,
  id: Schema.Literal("example"),
  kind: Schema.Literal("example"),
});
const Stdio = Schema.Struct({
  ...base,
  kind: Schema.Literal("stdio"),
  command: Schema.String.check(
    Schema.makeFilter((value) =>
      NodePath.isAbsolute(value) && !value.includes("\0")
        ? undefined
        : "Expected an absolute executable path.",
    ),
  ),
  args: Schema.Array(
    Schema.String.check(
      Schema.makeFilter((value) =>
        value.includes("\0") ? "Executable arguments cannot contain NUL." : undefined,
      ),
    ),
  ),
}).check(
  Schema.makeFilter((value) =>
    value.id === "example" ? "The example id is reserved." : undefined,
  ),
);

export const ForgeConfigEntry = Schema.Union([Example, Stdio]);
export type ForgeConfigEntry = typeof ForgeConfigEntry.Type;
export const ForgeIdInput = Schema.Struct({ instanceId: ForgeInstanceId });
export const ForgeSaveInput = Schema.Struct({
  forge: ForgeConfigEntry,
  create: Schema.optional(Schema.Boolean),
});
export const ForgeSimulation = Schema.Literals([
  "open",
  "closed",
  "merged",
  "unknown",
  "pending",
  "passing",
  "incomplete",
  "rate-limited",
  "unavailable",
]);
export type ForgeSimulation = typeof ForgeSimulation.Type;
export const ForgeSimulateInput = Schema.Struct({ state: ForgeSimulation });
const ForgeFile = Schema.Struct({
  version: Schema.Literal(1),
  forges: Schema.Array(ForgeConfigEntry),
}).check(
  Schema.makeFilter(({ forges }) =>
    new Set(forges.map(({ id }) => id)).size === forges.length
      ? undefined
      : "Forge instance ids must be unique.",
  ),
);
type ForgeFile = typeof ForgeFile.Type;
const defaultExample = { id: "example", kind: "example", enabled: false } as const;
export const DEFAULT_FORGE_FILE: ForgeFile = { version: 1, forges: [defaultExample] };

export class ForgeConfigError extends Schema.TaggedError<
  ForgeConfigError,
  { readonly brand: unique symbol }
>()("ForgeConfigError", {
  reason: Schema.Literals(["invalid", "not-found", "conflict", "managed", "storage"]),
  cause: Schema.optional(Schema.Defect()),
}) {}

const ForgeJson = Schema.fromJsonString(ForgeFile);
const decodeFile = Schema.decodeEffect(ForgeJson, { onExcessProperty: "error" });
const encodeFile = Schema.encodeEffect(ForgeJson);

export const readForgeConfig = Effect.fn("ForgeConfig.read")(function* (file: string) {
  const fs = yield* FileSystem.FileSystem;
  const value = yield* fs.readFileString(file).pipe(
    Effect.catchIf(
      (error) => error.reason._tag === "NotFound",
      () => Effect.succeed(null),
    ),
    Effect.mapError((cause) => new ForgeConfigError({ reason: "storage", cause })),
  );
  if (value === null) return DEFAULT_FORGE_FILE;
  const decoded = yield* decodeFile(value).pipe(
    Effect.mapError((cause) => new ForgeConfigError({ reason: "invalid", cause })),
  );
  return decoded.forges.some((entry) => entry.id === "example")
    ? decoded
    : { ...decoded, forges: [defaultExample, ...decoded.forges] };
});

export const writeForgeConfig = Effect.fn("ForgeConfig.write")(
  function* (file: string, config: ForgeFile) {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const directory = path.dirname(file);
    yield* fs.makeDirectory(directory, { recursive: true, mode: 0o700 });
    yield* Effect.scoped(
      Effect.gen(function* () {
        const staging = yield* fs.makeTempDirectoryScoped({ directory, prefix: ".write-" });
        const temporary = path.join(staging, "forges.json");
        yield* fs.writeFileString(temporary, (yield* encodeFile(config)) + "\n", {
          mode: 0o600,
        });
        yield* fs.rename(temporary, file);
      }),
    );
  },
  Effect.mapError((cause) => new ForgeConfigError({ reason: "storage", cause })),
);
