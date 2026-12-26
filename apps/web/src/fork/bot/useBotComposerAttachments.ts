import { useAtomValue } from "@effect/atom-react";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ChatAttachment } from "@t3tools/contracts/chatAttachment";
import * as Option from "effect/Option";
import { useEffect, useRef } from "react";
import { create } from "zustand";

import {
  DraftId,
  composerFileNeedsReattach,
  type ComposerFileAttachment,
  type ComposerImageAttachment,
  useComposerDraftStore,
  useComposerThreadDraft,
} from "../../composerDraftStore";
import type { ComposerPromptEditorHandle } from "../../components/ComposerPromptEditorTiptap";
import {
  attachmentsToReleaseOnUploadCapabilityLoss,
  environmentFileUploadLimit,
  fileAttachmentCapabilityBlockReason,
  fileAttachmentStagingLimit,
  fileFitsUploadLimit,
} from "../../components/chat/composerAttachmentFiles";
import { serializeComposerImages } from "../../components/chat/composerImagePersistence";
import {
  countPreparingComposerImages,
  usePreparingComposerImages,
} from "../../components/chat/preparingComposerImages";
import { useComposerAttachmentIntake } from "../../components/chat/useComposerAttachmentIntake";
import {
  getUploadedAttachments,
  refreshExpiredAttachmentUploads,
  releaseAttachmentUpload,
  releaseDraftAttachment,
  releaseDraftAttachments,
  startAttachmentUpload,
  useAttachmentUploadStore,
} from "../../lib/attachmentUploadQueue";
import { environmentServerConfigsAtom } from "../../state/server";
import {
  readEnvironmentScope,
  useEnvironmentScope,
  usePreparedConnection,
} from "../../state/session";

export function botComposerDraftId(environmentId: EnvironmentId, botId: string): DraftId {
  return DraftId.make(`bot-draft-${encodeURIComponent(JSON.stringify([environmentId, botId]))}`);
}

interface Submission {
  readonly sending: boolean;
  readonly error: string | null;
}

const useSubmissions = create<{
  readonly byDraft: Readonly<Partial<Record<DraftId, Submission>>>;
}>(() => ({ byDraft: {} }));

function setSubmission(target: DraftId, submission?: Submission) {
  useSubmissions.setState(({ byDraft }) => {
    const next = { ...byDraft };
    if (submission) next[target] = submission;
    else delete next[target];
    return { byDraft: next };
  });
}

export type SendBotMessage = (
  text: string,
  attachments?: ReadonlyArray<ChatAttachment>,
) => Promise<string | null>;

const noAttachmentReferences = () => false;
const notReverting = { current: false };

export function useBotComposerAttachments(
  environmentId: EnvironmentId,
  target: DraftId,
  editorRef: React.RefObject<ComposerPromptEditorHandle | null>,
  onSend: SendBotMessage,
) {
  const draft = useComposerThreadDraft(target);
  const { images, files } = draft;
  const preparingImages = usePreparingComposerImages(target);
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const config = useAtomValue(environmentServerConfigsAtom, (configs) =>
    configs.get(environmentId),
  );
  const preparedConnection = Option.getOrNull(usePreparedConnection(environmentId));
  const uploadLimit = environmentFileUploadLimit(config ?? null, preparedConnection);
  const capabilities = {
    attachmentUploadsCapabilityKnown: config !== undefined,
    supportsAttachmentUploads: config !== undefined,
    maxFileAttachmentBytes: uploadLimit.maxFileAttachmentBytes,
  };
  const { indirectRoute: indirectUploadRoute } = uploadLimit;
  const { attachmentUploadsCapabilityKnown, supportsAttachmentUploads, maxFileAttachmentBytes } =
    capabilities;
  const fileStagingLimit = fileAttachmentStagingLimit(capabilities);
  const submission = useSubmissions((state) => state.byDraft[target]);
  const sending = submission?.sending === true;
  const uploadsReady = useAttachmentUploadStore((state) =>
    [...images, ...files].every(({ id }) => {
      const upload = state.uploadsByImageId[id];
      return upload?.status === "ready" && upload.environmentId === environmentId;
    }),
  );
  const canAttach = canOperate && supportsAttachmentUploads && !sending;
  const hasAttachments = images.length + files.length > 0;
  const canSend =
    !sending &&
    preparingImages.length === 0 &&
    (hasAttachments
      ? canAttach &&
        uploadsReady &&
        fileAttachmentCapabilityBlockReason({
          ...capabilities,
          files,
          environmentId,
          indirectRoute: indirectUploadRoute,
        }) === null
      : draft.prompt.trim() !== "");

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- hands draft attachments to the environment upload queue, including after hydration and reconnect
  useEffect(() => {
    if (!attachmentUploadsCapabilityKnown) return;
    if (!supportsAttachmentUploads) {
      for (const attachment of attachmentsToReleaseOnUploadCapabilityLoss([...images, ...files])) {
        releaseAttachmentUpload(attachment.id);
      }
      return;
    }
    if (!canOperate) return;
    const fitsLimit = (file: ComposerFileAttachment) =>
      fileFitsUploadLimit(file, maxFileAttachmentBytes, environmentId);
    for (const attachment of attachmentsToReleaseOnUploadCapabilityLoss(
      files.filter((file) => !fitsLimit(file)),
    )) {
      releaseAttachmentUpload(attachment.id);
    }
    for (const image of images) {
      startAttachmentUpload({ environmentId, image, draftTarget: target });
    }
    for (const file of files) {
      if (!composerFileNeedsReattach(file) && fitsLimit(file)) {
        startAttachmentUpload({ environmentId, image: file, draftTarget: target });
      }
    }
  }, [
    attachmentUploadsCapabilityKnown,
    canOperate,
    supportsAttachmentUploads,
    environmentId,
    target,
    images,
    files,
    maxFileAttachmentBytes,
  ]);

  const promptRef = useRef("");
  const composerImagesRef = useRef<ComposerImageAttachment[]>([]);
  const composerFilesRef = useRef<typeof files>([]);
  const readDraft = () => useComposerDraftStore.getState().getComposerDraft(target);
  const isSending = () => useSubmissions.getState().byDraft[target]?.sending === true;
  const setAttachmentError = (error: string | null) => {
    if (isSending()) return;
    setSubmission(target, error === null ? undefined : { sending: false, error });
  };
  const addImages = (incoming: ComposerImageAttachment[]) => {
    const store = useComposerDraftStore.getState();
    const ids = store.addImages(target, incoming);
    const added = incoming.filter((image) => ids.includes(image.id));
    if (added.length > 0) {
      void serializeComposerImages(added, []).then((serialized) =>
        store.appendPersistedAttachments(target, added, serialized),
      );
    }
    return ids;
  };
  function removeAttachment(type: "image" | "file", id: string) {
    if (isSending()) return;
    const current = readDraft();
    const attachment = (type === "image" ? current?.images : current?.files)?.find(
      (candidate) => candidate.id === id,
    );
    if (!attachment) return;
    const store = useComposerDraftStore.getState();
    if (type === "image") store.removeImage(target, id);
    else store.removeFile(target, id);
    releaseDraftAttachment(attachment);
  }
  const intake = useComposerAttachmentIntake({
    activeThreadId: null,
    standaloneDraft: {
      canAttach: () =>
        !isSending() &&
        supportsAttachmentUploads &&
        readEnvironmentScope(environmentId, AuthOrchestrationOperateScope),
    },
    activePendingProgress: null,
    activePendingIsResponding: false,
    pendingUserInputs: [],
    supportsQuestionAttachments: false,
    isLiteralPendingAnswer: false,
    projectSelectionRequired: false,
    questionAttachmentTarget: null,
    attachmentTargetKey: target,
    attachmentDraftTarget: target,
    fileStagingLimit,
    indirectUploadRoute,
    promptRef,
    composerImagesRef,
    composerFilesRef,
    composerEditorRef: editorRef,
    isRevertingCheckpointRef: notReverting,
    setThreadError: (_threadId, error) => setAttachmentError(error),
    countReservedAttachments: () => {
      const current = readDraft();
      return (
        (current?.images.length ?? 0) +
        (current?.files.length ?? 0) +
        countPreparingComposerImages(target)
      );
    },
    addComposerImage: (image) => addImages([image]),
    addComposerImagesToDraft: addImages,
    addComposerFilesToDraft: (incoming) =>
      useComposerDraftStore.getState().addFiles(target, incoming),
    removeComposerImageFromDraft: (id) => removeAttachment("image", id),
    insertAttachmentReferences: noAttachmentReferences,
  });

  const sendAttachments = async (
    text: string,
    images: Parameters<typeof getUploadedAttachments>[0]["images"],
  ) => {
    setSubmission(target, { sending: true, error: null });
    await refreshExpiredAttachmentUploads({ environmentId, images, draftTarget: target });
    const uploaded = getUploadedAttachments({ environmentId, images });
    if (!uploaded) {
      setSubmission(target, {
        sending: false,
        error: "Retry or remove failed uploads before sending.",
      });
      return;
    }
    useComposerDraftStore.getState().clearDraftThread(target);
    releaseDraftAttachments(images);
    setSubmission(target);
    void onSend(text, uploaded);
  };

  const send = () => {
    if (isSending() || countPreparingComposerImages(target) > 0) return false;
    const current = readDraft();
    if (!current) return false;
    const text = current.prompt.trim();
    const images = [...current.images, ...current.files];
    if (images.length > 0) {
      if (
        !canAttach ||
        fileAttachmentCapabilityBlockReason({
          ...capabilities,
          files: current.files,
          environmentId,
          indirectRoute: indirectUploadRoute,
        }) ||
        !getUploadedAttachments({ environmentId, images })
      )
        return false;

      void sendAttachments(text, images);
      return true;
    }
    if (text === "") return false;
    setSubmission(target);
    useComposerDraftStore.getState().setPrompt(target, "");
    void onSend(text);
    return true;
  };

  return {
    draft,
    canAttach,
    canOperate,
    canSend,
    sending,
    error: submission?.error,
    preparingImages,
    supportsAttachmentUploads,
    maxFileAttachmentBytes,
    fileStagingLimit,
    setAttachmentError,
    send,
    addAttachments: intake.addComposerAttachments,
    removeImage: (id: string) => {
      if (!isSending()) intake.removeComposerImage(id);
    },
    removeFile: (id: string) => removeAttachment("file", id),
  };
}
