import {
  ChatAttachmentId,
  ChatFileAttachment,
  ChatImageAttachment,
  getProviderAttachmentLimitError,
  type ChatAttachment,
} from "@t3tools/contracts/chatAttachment";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Schema from "effect/Schema";

import { resolveAttachmentRelativePath } from "../../attachmentPaths.ts";
import {
  attachmentFileExtension,
  createPendingAttachmentId,
  parseThreadSegmentFromAttachmentId,
  resolveAttachmentPath,
  toSafeThreadAttachmentSegment,
} from "../../attachmentStore.ts";
import * as ServerConfig from "../../config.ts";
import * as AttachmentClaims from "../../orchestration-v2/AttachmentClaims.ts";
import * as DocumentText from "../../provider/DocumentText.ts";
import { toolError } from "./connectors/types.ts";
import { BotOperationError } from "./errors.ts";
import type { ChatMessage } from "./store.ts";

export type AttachmentFile = { readonly path: string } & (
  | Omit<ChatImageAttachment, "id">
  | Omit<ChatFileAttachment, "id">
);

export const isWorkerAttachment = Schema.is(
  Schema.Union([ChatImageAttachment, ChatFileAttachment]),
);

/**
 * Copies each file in as a pending upload, as a client upload leaves it, so the thread's own
 * send claims it like any composer attachment.
 */
export const stageAttachments = Effect.fn("ForkBot.stageAttachments")(function* (
  files: ReadonlyArray<AttachmentFile>,
) {
  if (files.length === 0) return [];
  const fileSystem = yield* FileSystem.FileSystem;
  const documents = yield* DocumentText.DocumentText;
  const { attachmentsDir } = yield* ServerConfig.ServerConfig;
  const staged: string[] = [];
  return yield* Effect.forEach(files, ({ path, ...file }) =>
    Effect.gen(function* () {
      const attachment = {
        ...file,
        id: ChatAttachmentId.make(
          createPendingAttachmentId(
            file.type === "file" ? attachmentFileExtension(file.name) : undefined,
          ),
        ),
      };
      const target = resolveAttachmentPath({ attachmentsDir, attachment });
      if (target === null) return yield* toolError(`${file.name} cannot be attached.`);
      yield* fileSystem.makeDirectory(attachmentsDir, { recursive: true });
      staged.push(target);
      yield* fileSystem.copyFile(path, target);
      yield* documents.ensure(target);
      return attachment;
    }).pipe(
      Effect.catchTags({
        PlatformError: (cause) =>
          Effect.fail(new BotOperationError({ stage: "stage-attachment", cause })),
      }),
    ),
  ).pipe(Effect.onError(() => AttachmentClaims.releaseClaimedAttachments(staged)));
});

export const verifiedChatAttachments = Effect.fn("ForkBot.verifiedChatAttachments")(function* (
  messages: ReadonlyArray<Pick<ChatMessage, "attachments" | "renders">>,
) {
  const candidates = messages.flatMap(({ attachments }) => attachments ?? []);
  if (candidates.length === 0) return [];
  const { attachmentsDir } = yield* ServerConfig.ServerConfig;
  const fs = yield* FileSystem.FileSystem;
  const seen = new Set(
    messages.flatMap(({ renders }) => (renders ?? []).map((render) => render.attachmentId)),
  );
  const files: AttachmentFile[] = [];
  for (const attachment of candidates) {
    if (seen.has(attachment.id) || !isWorkerAttachment(attachment)) continue;
    seen.add(attachment.id);
    if (
      AttachmentClaims.attachmentIsPendingUpload(attachment) ||
      getProviderAttachmentLimitError([...files, attachment]) !== undefined
    )
      continue;
    const path = resolveAttachmentPath({ attachmentsDir, attachment });
    if (path === null) continue;
    const stat = yield* fs.lstat(path).pipe(Effect.orElseSucceed(() => null));
    if (stat?.type !== "File" || Number(stat.size) !== attachment.sizeBytes) continue;
    const { id: _id, ...file } = attachment;
    files.push({ ...file, path });
  }
  return files;
});

export const releasePendingAttachments = Effect.fn("ForkBot.releasePendingAttachments")(function* (
  attachments: readonly ChatAttachment[],
) {
  if (attachments.length === 0) return;
  const { attachmentsDir } = yield* ServerConfig.ServerConfig;
  yield* AttachmentClaims.releaseClaimedAttachments(
    attachments.flatMap(
      (attachment) => resolveAttachmentPath({ attachmentsDir, attachment }) ?? [],
    ),
  );
});

export const releaseThreadAttachmentClaims = Effect.fn("ForkBot.releaseThreadAttachmentClaims")(
  function* (threadId: string) {
    const segment = toSafeThreadAttachmentSegment(threadId);
    if (segment === null) return;
    const { attachmentsDir } = yield* ServerConfig.ServerConfig;
    const fs = yield* FileSystem.FileSystem;
    const warn = (cause: unknown) =>
      Effect.logWarning("Could not remove attachments from a rejected Bot launch.", {
        threadId,
        cause,
      });
    const entries = yield* fs
      .readDirectory(attachmentsDir)
      .pipe(Effect.catchTags({ PlatformError: (cause) => warn(cause).pipe(Effect.as([])) }));
    // The claim assigns a fresh UUID. Media and extraction sidecars share the same thread segment.
    for (const entry of entries) {
      const dot = entry.indexOf(".");
      if (dot < 0 || parseThreadSegmentFromAttachmentId(entry.slice(0, dot)) !== segment) {
        continue;
      }
      const path = resolveAttachmentRelativePath({ attachmentsDir, relativePath: entry });
      if (path !== null) {
        yield* fs.remove(path, { force: true }).pipe(Effect.catchTags({ PlatformError: warn }));
      }
    }
  },
);
