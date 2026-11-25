import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Artifacts from "./artifacts.ts";

const setup = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const dir = yield* fs.makeTempDirectoryScoped({ prefix: "inbox-artifacts-" });
  const build = (fileSystem = fs) =>
    Artifacts.Artifacts.pipe(
      Effect.provide(Artifacts.layer),
      Effect.provideService(FileSystem.FileSystem, fileSystem),
    );
  return { fs, dir, build };
});

describe("Artifacts recovery", () => {
  it.effect("finishes archiving a sent reply before honoring interruption", () =>
    Effect.gen(function* () {
      const h = yield* setup;
      const archived = yield* Deferred.make<void>();
      const resume = yield* Deferred.make<void>();
      const files = yield* h.build(
        FileSystem.FileSystem.of({
          ...h.fs,
          writeFileString: (file, content, options) =>
            h.fs
              .writeFileString(file, content, options)
              .pipe(
                Effect.tap(() =>
                  file.includes("/sent.")
                    ? Deferred.succeed(archived, undefined).pipe(
                        Effect.andThen(Deferred.await(resume)),
                      )
                    : Effect.void,
                ),
              ),
        }),
      );
      const writer = yield* files
        .recordSent({
          itemDir: h.dir,
          text: "edited",
          messageId: "message",
          sentAt: "2026-11-28T00:00:00.000Z",
        })
        .pipe(Effect.forkChild);
      yield* Deferred.await(archived);
      yield* Effect.sync(() => writer.interruptUnsafe());
      yield* Deferred.succeed(resume, undefined);
      expect(Exit.isFailure(yield* Fiber.await(writer))).toBe(true);
      expect(yield* files.readSent(h.dir)).toEqual([
        { sentAt: "2026-11-28T00:00:00.000Z", text: "edited" },
      ]);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});
