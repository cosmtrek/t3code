import { useAtomValue } from "@effect/atom-react";
import {
  AuthOrchestrationOperateScope,
  type ChatAttachment,
  type EnvironmentId,
} from "@t3tools/contracts";
import { useEffect, useRef } from "react";
import { create } from "zustand";

import {
  DraftId,
  composerFileNeedsReattach,
  type ComposerImageAttachment,
  useComposerDraftStore,
  useComposerThreadDraft,
} from "../../composerDraftStore";
import type { ComposerPromptEditorHandle } from "../../components/ComposerPromptEditorTiptap";
import {
  fileAttachmentCapabilityBlockReason,
  fileAttachmentStagingLimit,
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
  releaseDraftAttachment,
  releaseDraftAttachments,
  startAttachmentUpload,
  useAttachmentUploadStore,
} from "../../lib/attachmentUploadQueue";
import { environmentServerConfigsAtom } from "../../state/server";
import { readEnvironmentScope, useEnvironmentScope } from "../../state/session";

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
  const capabilities = {
    attachmentUploadsCapabilityKnown: config !== undefined,
    supportsAttachmentUploads: config !== undefined,
    maxFileAttachmentBytes:
      config?.environment.capabilities.fileAttachments?.maxUploadBytes ?? null,
  };
  const { supportsAttachmentUploads, maxFileAttachmentBytes } = capabilities;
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
        fileAttachmentCapabilityBlockReason({ ...capabilities, files }) === null
      : draft.prompt.trim() !== "");

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- hands draft attachments to the environment upload queue, including after hydration and reconnect
  useEffect(() => {
    if (!canOperate || !supportsAttachmentUploads) return;
    for (const image of images) {
      startAttachmentUpload({ environmentId, image, draftTarget: target });
    }
    if (fileStagingLimit === null) return;
    for (const file of files) {
      if (!composerFileNeedsReattach(file) && file.sizeBytes <= fileStagingLimit) {
        startAttachmentUpload({ environmentId, image: file, draftTarget: target });
      }
    }
  }, [
    canOperate,
    supportsAttachmentUploads,
    environmentId,
    target,
    images,
    files,
    fileStagingLimit,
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
      target,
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
    fileStagingLimit,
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
    const error = uploaded
      ? await onSend(text, uploaded)
      : "Retry or remove failed uploads before sending.";
    if (error === null) {
      useComposerDraftStore.getState().clearDraftThread(target);
      releaseDraftAttachments(images);
    }
    setSubmission(target, error === null ? undefined : { sending: false, error });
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
        fileAttachmentCapabilityBlockReason({ ...capabilities, files: current.files }) ||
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
