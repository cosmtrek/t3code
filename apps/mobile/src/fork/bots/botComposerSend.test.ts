import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ServerConfig } from "@t3tools/contracts/server";
import { pendingBotMessage, type PendingBotMessage } from "@t3tools/fork-client/bots";
import * as Effect from "effect/Effect";
import { expect, it, vi } from "vite-plus/test";

import { uploadComposerAttachmentShared } from "../../state/composer-attachment-uploads";
import { forkRequest } from "../forkApi";
import {
  canSendBotDraft,
  failPendingBotSend,
  sendBotDraft,
  sendPendingBotMessage,
} from "./botComposerSend";

vi.mock("../../state/composer-attachment-uploads", () => ({
  uploadComposerAttachmentShared: vi.fn(),
}));
vi.mock("../../state/session", () => ({ readEnvironmentScope: () => true }));
vi.mock("../../state/assets", () => ({ assetEnvironment: {} }));
vi.mock("../../state/attachments", () => ({ attachmentEnvironment: {} }));
vi.mock("expo-crypto", () => ({ randomUUID: () => "local-id" }));
vi.mock("../forkApi", () => ({ forkRequest: vi.fn() }));

const environmentId = EnvironmentId.make("target");
const photo = {
  id: "draft-photo",
  type: "image",
  name: "photo.png",
  mimeType: "image/png",
  sizeBytes: 32,
  dataUrl: "data:image/png;base64,YWJj",
  previewUri: "file:///photo.png",
} as const;
const draft = { text: " ", attachments: [photo] };
const config = { environment: { capabilities: {} } } as ServerConfig;

it("allows an attachment-only draft only after the target environment's upload is ready", () => {
  const input = { environmentId, draft, config, connected: true, canOperate: true };
  const ready = {
    "target:draft-photo": { status: "ready" },
  } as const;

  expect(canSendBotDraft({ ...input, uploads: {} })).toBe(false);
  expect(
    canSendBotDraft({
      ...input,
      uploads: { "target:draft-photo": { status: "uploading", progress: 0.5 } },
    }),
  ).toBe(false);
  expect(
    canSendBotDraft({ ...input, uploads: { "other:draft-photo": ready["target:draft-photo"] } }),
  ).toBe(false);
  expect(canSendBotDraft({ ...input, connected: false, uploads: ready })).toBe(false);
  expect(canSendBotDraft({ ...input, canOperate: false, uploads: ready })).toBe(false);
  expect(canSendBotDraft({ ...input, config: null, uploads: ready })).toBe(false);
  expect(canSendBotDraft({ ...input, uploads: ready })).toBe(true);
});

it("sends the verified pending attachment ID with an empty text and returns the server message ID", async () => {
  vi.mocked(uploadComposerAttachmentShared).mockReturnValueOnce(Effect.succeed("pending-fresh"));
  vi.mocked(forkRequest).mockResolvedValueOnce({ messageId: "sent-id" });
  const onPending = vi.fn();
  const uploadedAttachment = {
    type: "image",
    id: "pending-fresh",
    name: photo.name,
    mimeType: photo.mimeType,
    sizeBytes: photo.sizeBytes,
  };
  const result = await sendBotDraft({
    environmentId,
    botId: "bot-id",
    draft: {
      ...draft,
      attachments: [
        { ...photo, uploadEnvironmentId: environmentId, uploadedAttachmentId: "pending-old" },
      ],
    },
    onPending,
  });

  expect(forkRequest).toHaveBeenCalledWith(environmentId, "/bots/send", {
    method: "POST",
    body: { botId: "bot-id", text: "", attachments: [uploadedAttachment] },
  });
  expect(onPending).toHaveBeenCalledWith(
    expect.objectContaining({ text: "", attachments: [uploadedAttachment] }),
  );
  expect(result).toBe("sent-id");
});

it("keeps both failed text and attachment sends retryable with the same payload", async () => {
  const withAttachment = pendingBotMessage("", [
    {
      type: "image",
      id: "photo",
      name: photo.name,
      mimeType: photo.mimeType,
      sizeBytes: photo.sizeBytes,
    },
  ]);
  vi.mocked(forkRequest).mockRejectedValueOnce(new Error("Connection lost"));
  let entry: PendingBotMessage | undefined;
  await expect(
    sendBotDraft({
      environmentId,
      botId: "bot-id",
      draft: { text: "  Hello  ", attachments: [] },
      onPending: (pending) => {
        entry = pending;
      },
    }),
  ).rejects.toThrow("Connection lost");

  const failed = { ...entry!, failed: true };
  expect(failPendingBotSend([entry!, withAttachment], entry!.key)).toEqual([
    failed,
    withAttachment,
  ]);
  expect(failPendingBotSend([failed, withAttachment], withAttachment.key)).toEqual([
    failed,
    { ...withAttachment, failed: true },
  ]);

  vi.mocked(forkRequest).mockResolvedValueOnce({ messageId: "retried-id" });
  await expect(sendPendingBotMessage(environmentId, "bot-id", failed)).resolves.toBe("retried-id");
  expect(forkRequest).toHaveBeenLastCalledWith(environmentId, "/bots/send", {
    method: "POST",
    body: { botId: "bot-id", text: "Hello" },
  });
});
