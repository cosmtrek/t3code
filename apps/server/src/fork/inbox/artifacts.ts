// oxlint-disable-next-line effecttsgo/node-builtin-import -- Sent filenames retain SHA256 hex encoding.
import * as NodeCrypto from "node:crypto";

import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import type * as PlatformError from "effect/PlatformError";

interface SentRecord {
  readonly sentAt: string;
  readonly text: string;
}
interface SentInput {
  readonly itemDir: string;
  readonly text: string;
  readonly files?: ReadonlyArray<string>;
  readonly messageId: string;
  readonly sentAt: string;
}

export class Artifacts extends Context.Service<
  Artifacts,
  {
    readonly threadContextDir: (itemsDir: string, itemId: string, threadId: string) => string;
    readonly recordSent: (input: SentInput) => Effect.Effect<void, PlatformError.PlatformError>;
    readonly readSent: (dir: string) => Effect.Effect<ReadonlyArray<SentRecord>>;
  }
>()("t3/fork/inbox/artifacts") {}

const sentMessageId = (messageId: string) => `messageId: ${JSON.stringify(messageId)}`;

const make = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const readText = (file: string) => fs.readFileString(file).pipe(Effect.orElseSucceed(() => null));
  return Artifacts.of({
    threadContextDir: (itemsDir, itemId, threadId) =>
      path.join(itemsDir, itemId, threadId.replace(/[^A-Za-z0-9._-]/g, "_")),
    recordSent: Effect.fn("Artifacts.recordSent")(function* (input) {
      const stamp = input.sentAt.replace(/[:.]/g, "-");
      const tag = NodeCrypto.createHash("sha256").update(input.messageId).digest("hex").slice(0, 8);
      yield* fs.makeDirectory(input.itemDir, { recursive: true });
      yield* fs.writeFileString(
        path.join(input.itemDir, `sent.${stamp}.${tag}.md`),
        [
          "---",
          sentMessageId(input.messageId),
          `sentAt: ${input.sentAt}`,
          "---",
          "",
          ...(input.text.length > 0 ? [input.text] : []),
          ...(input.files ?? []).map((name) => `[file: ${name}]`),
          "",
        ].join("\n"),
        { flag: "wx" },
      );
    }, Effect.uninterruptible),
    readSent: Effect.fn("Artifacts.readSent")(function* (dir) {
      const names = yield* fs.readDirectory(dir).pipe(Effect.orElseSucceed(() => []));
      const records = yield* Effect.forEach(
        names.filter((name) => name.startsWith("sent.") && name.endsWith(".md")),
        (name) =>
          Effect.gen(function* () {
            const match = /^---\n([\s\S]*?)\n---\n\n([\s\S]*)$/.exec(
              (yield* readText(path.join(dir, name))) ?? "",
            );
            if (match === null) return null;
            const fields = new Map(
              match[1]!.split("\n").map((line) => {
                const colon = line.indexOf(":");
                return [line.slice(0, colon), line.slice(colon + 1).trim()] as const;
              }),
            );
            const sentAt = fields.get("sentAt");
            return sentAt === undefined ? null : { sentAt, text: match[2]!.trimEnd() };
          }),
        { concurrency: "unbounded" },
      );
      return records
        .filter((record) => record !== null)
        .toSorted((left, right) => right.sentAt.localeCompare(left.sentAt));
    }),
  });
});

export const layer = Layer.effect(Artifacts, make);
