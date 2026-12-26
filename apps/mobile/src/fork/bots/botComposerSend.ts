import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ServerConfig } from "@t3tools/contracts/server";
import { pendingBotMessage, type PendingBotMessage } from "@t3tools/fork-client/bots";
import * as Effect from "effect/Effect";

import { prepareTurnAttachments } from "../../lib/attachmentUpload";
import {
  canUploadComposerAttachment,
  composerAttachmentUploadKey,
  type ComposerAttachmentUploadState,
} from "../../lib/composerAttachmentUploadQueue";
import { uploadComposerAttachmentShared } from "../../state/composer-attachment-uploads";
import type { ComposerDraft } from "../../state/use-composer-drafts";
import { forkRequest } from "../forkApi";

type BotDraft = Pick<ComposerDraft, "text" | "attachments">;

export function canSendBotDraft(input: {
  readonly draft: BotDraft;
  readonly environmentId: EnvironmentId;
  readonly connected: boolean;
  readonly canOperate: boolean;
  readonly config: ServerConfig | null | undefined;
  readonly uploads: Readonly<Record<string, ComposerAttachmentUploadState>>;
}): boolean {
  const { draft, environmentId, connected, canOperate, config, uploads } = input;
  return (
    connected &&
    canOperate &&
    (draft.text.trim() !== "" || draft.attachments.length > 0) &&
    draft.attachments.every(
      (attachment) =>
        canUploadComposerAttachment(attachment, config) &&
        uploads[composerAttachmentUploadKey(environmentId, attachment.id)]?.status === "ready",
    )
  );
}

export async function sendBotDraft(input: {
  readonly environmentId: EnvironmentId;
  readonly botId: string;
  readonly draft: BotDraft;
  readonly onPending: (entry: PendingBotMessage) => void;
}): Promise<string> {
  const { environmentId, botId, draft } = input;
  const prepared = await Effect.runPromise(
    prepareTurnAttachments({
      environmentId,
      attachments: draft.attachments,
      supportsImageUploads: true,
      uploadAttachment: (attachment) => uploadComposerAttachmentShared(environmentId, attachment),
    }),
  );
  if (prepared.status !== "ready") throw new Error("Could not prepare attachments.");
  const attachments = prepared.attachments.map((attachment) => {
    if ("dataUrl" in attachment) throw new Error("Could not upload an attachment.");
    return attachment;
  });
  const entry = pendingBotMessage(draft.text, attachments);
  input.onPending(entry);
  return sendPendingBotMessage(environmentId, botId, entry);
}

export async function sendPendingBotMessage(
  environmentId: EnvironmentId,
  botId: string,
  entry: PendingBotMessage,
): Promise<string> {
  const { messageId } = await forkRequest<{ messageId: string }>(environmentId, "/bots/send", {
    method: "POST",
    body: {
      botId,
      text: entry.text,
      ...(entry.attachments ? { attachments: entry.attachments } : {}),
    },
  });
  return messageId;
}

export function failPendingBotSend(pending: ReadonlyArray<PendingBotMessage>, key: string) {
  return pending.map((entry) => (entry.key === key ? { ...entry, failed: true } : entry));
}
