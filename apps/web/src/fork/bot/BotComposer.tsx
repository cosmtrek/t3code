import type { AssistantCitation, EnvironmentId } from "@t3tools/contracts";
import {
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
  type ClipboardEvent,
  type ReactNode,
  type Ref,
} from "react";

import { ComposerSurface } from "../../components/chat/ComposerSurface";
import {
  ComposerAttachButton,
  ComposerAttachInput,
  ComposerAttachmentFileList,
  ComposerAttachmentMediaRow,
  ComposerFilePreviewDialog,
} from "../../components/chat/ComposerAttachmentStrip";
import { ExpandedImageDialog } from "../../components/chat/ExpandedImageDialog";
import { type ExpandedImagePreview } from "../../components/chat/ExpandedImagePreview";
import {
  clipboardHtmlImageContent,
  composerOtherFilesForPresentation,
  imagesToAttachBesidePastedText,
  isPreviewableComposerVideo,
  shouldHandleComposerAttachmentPaste,
} from "../../components/chat/composerAttachmentFiles";
import {
  makeWorkspaceFileDropHandlers,
  splitTransferredFiles,
} from "../../components/chat/workspaceFileDrop";
import {
  ComposerPromptEditorTiptap as ComposerPromptEditor,
  type ComposerPromptEditorHandle,
} from "../../components/ComposerPromptEditorTiptap";
import { EMPTY_COMPOSER_CONTEXT_RECORDS } from "../../components/composerContextPresentation";
import { useComposerDraftStore } from "../../composerDraftStore";
import {
  collapseExpandedComposerCursor,
  composerRequiresModifier,
  extendReplacementRangeForTrailingSpace,
  formatAssistantCitationForComposer,
  replaceTextRange,
} from "../../composer-logic";
import { useClientSettings } from "../../hooks/useSettings";
import { useTheme } from "../../hooks/useTheme";
import type { AssistantCitationSourceAnchor } from "../../lib/assistantTextSelection";
import { cn, isMacPlatform } from "../../lib/utils";
import { SendButton } from "../inbox/ReplyBox";
import {
  botComposerDraftId,
  type SendBotMessage,
  useBotComposerAttachments,
} from "./useBotComposerAttachments";

export interface BotComposerHandle {
  /** Puts the citation at the caret and opens its comment beside the cited text, as a thread does. */
  cite: (citation: AssistantCitation, sourceAnchor: AssistantCitationSourceAnchor) => boolean;
}

/**
 * The bot chat's message box: T3 Code's prompt editor, so citations behave as in a thread, in the
 * inbox's reply-box frame. It sends the prompt as written, citation links and all.
 */
export function BotComposer({
  ref,
  environmentId,
  botId,
  placeholder,
  status,
  onSend,
}: {
  readonly ref: Ref<BotComposerHandle>;
  readonly environmentId: EnvironmentId;
  readonly botId: string;
  readonly placeholder: string;
  readonly status?: ReactNode;
  readonly onSend: SendBotMessage;
}) {
  const editorRef = useRef<ComposerPromptEditorHandle>(null);
  const pickerRef = useRef<HTMLInputElement>(null);
  const draftKey = botComposerDraftId(environmentId, botId);
  const attachments = useBotComposerAttachments(environmentId, draftKey, editorRef, onSend);
  const { draft, sending, canAttach } = attachments;
  const { prompt, images, files } = draft;
  const videos = files.filter((file) => isPreviewableComposerVideo(file, environmentId));
  const otherFiles = composerOtherFilesForPresentation(files, environmentId, new Set());
  const { resolvedTheme } = useTheme();
  const [expandedImage, setExpandedImage] = useState<ExpandedImagePreview | null>(null);
  const previewItem = expandedImage?.images[expandedImage.index];
  const ownedPreviewUrl = previewItem?.ownsSrc ? previewItem.src : null;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- releases the temporary video URL when its preview closes or the bot changes
  useEffect(() => {
    if (ownedPreviewUrl === null) return;
    return () => URL.revokeObjectURL(ownedPreviewUrl);
  }, [ownedPreviewUrl]);
  const [previewFileId, setPreviewFileId] = useState<string | null>(null);
  const previewFile = files.find((file) => file.id === previewFileId);
  const [dragActive, setDragActive] = useState(false);
  const [cursor, setCursor] = useState(() => collapseExpandedComposerCursor(prompt, prompt.length));
  const sendShortcut = useClientSettings((settings) => settings.sendShortcut);
  const richTextEnabled = useClientSettings((settings) => settings.composerRichTextEnabled);
  const needsModifier = composerRequiresModifier(sendShortcut, prompt);
  const write = (next: string) => useComposerDraftStore.getState().setPrompt(draftKey, next);

  const send = () => {
    const sent = attachments.send();
    if (sent && images.length === 0 && files.length === 0) setCursor(0);
    return sent;
  };

  const drop = makeWorkspaceFileDropHandlers({
    setDragActive: (active) => setDragActive(active && canAttach),
    addFiles: (files) => void attachments.addAttachments(files),
    addFolders: () => {
      if (canAttach) attachments.setAttachmentError("Attach individual files instead of folders.");
    },
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- clears the highlight when a drag is cancelled without a dragleave event
  useEffect(() => {
    if (!dragActive) return;
    const clear = () => setDragActive(false);
    window.addEventListener("dragend", clear);
    return () => window.removeEventListener("dragend", clear);
  }, [dragActive]);

  const paste = (event: ClipboardEvent<HTMLElement>) => {
    if (!canAttach) return;
    const { files, folders } = splitTransferredFiles(event.clipboardData);
    const plainText = event.clipboardData.getData("text/plain");
    const htmlImageContent =
      files.length > 0 && plainText.length > 0
        ? clipboardHtmlImageContent(event.clipboardData.getData("text/html"))
        : "none";
    if (
      folders.length > 0 ||
      shouldHandleComposerAttachmentPaste({
        files,
        plainText,
        bypassAutoAttachment: false,
        htmlIsOnlyImage: htmlImageContent === "only-image",
      })
    ) {
      event.preventDefault();
      event.stopPropagation();
      if (files.length > 0) void attachments.addAttachments(files);
      else attachments.setAttachmentError("Attach individual files instead of folders.");
      return;
    }
    const images = imagesToAttachBesidePastedText({
      files,
      plainText,
      bypassAutoAttachment: false,
      htmlHasImageAndText: htmlImageContent === "image-and-text",
    });
    if (images.length > 0) void attachments.addAttachments(images);
  };

  useImperativeHandle(ref, () => ({
    cite: (citation, sourceAnchor) => {
      const editor = editorRef.current;
      if (!editor || sending) return false;
      const snapshot = editor.readSnapshot();
      const at = snapshot.expandedCursor;
      const text = formatAssistantCitationForComposer(citation);
      const before = at > 0 && !/\s/.test(snapshot.value[at - 1] ?? "");
      const end = extendReplacementRangeForTrailingSpace(snapshot.value, at, text);
      const next = replaceTextRange(snapshot.value, at, end, before ? ` ${text}` : text);
      editor.requestCitationComment({
        previousValue: snapshot.value,
        value: next.text,
        citationStart: at + (before ? 1 : 0),
        sourceAnchor,
        insertedSpaces: { before, after: end === at },
      });
      write(next.text);
      return true;
    },
  }));

  return (
    <form
      onDragEnterCapture={drop.onDragEnter}
      onDragOverCapture={drop.onDragOver}
      onDragLeaveCapture={drop.onDragLeave}
      onDropCapture={drop.onDrop}
      onSubmit={(event) => {
        event.preventDefault();
        send();
      }}
    >
      <ComposerAttachInput
        ref={pickerRef}
        addComposerAttachments={attachments.addAttachments}
        focusComposer={() => editorRef.current?.focus()}
      />
      <ComposerSurface.Shell className="max-w-none">
        <ComposerSurface.Host
          className={cn(dragActive && "bg-accent/45 ring-1 ring-inset ring-primary/70")}
        >
          <div className="relative z-10 flex flex-col">
            <div className="px-4 pt-3.5 pb-2 sm:pt-4">
              {images.length + files.length + attachments.preparingImages.length > 0 ? (
                <fieldset disabled={sending} className="min-w-0 border-0 p-0">
                  {images.length + attachments.preparingImages.length + videos.length > 0 ? (
                    <ComposerAttachmentMediaRow
                      images={images}
                      expandedImages={images}
                      preparingImages={attachments.preparingImages}
                      videos={videos}
                      pendingSnapShotAnimations={[]}
                      pendingSnapShotIds={[]}
                      uncommittedSnapShotIds={[]}
                      nonPersistedImageIds={draft.nonPersistedImageIds}
                      snapShotAnimations={false}
                      supportsAttachmentUploads={attachments.supportsAttachmentUploads}
                      maxFileAttachmentBytes={attachments.maxFileAttachmentBytes}
                      environmentId={environmentId}
                      attachmentDraftTarget={draftKey}
                      canOperateThread={canAttach}
                      onCopySnapshot={async () => {}}
                      onExpandImage={setExpandedImage}
                      onFileOpen={(attachment) =>
                        setPreviewFileId(
                          files.find((file) => file.uploadedAttachmentId === attachment.id)?.id ??
                            null,
                        )
                      }
                      onRemoveImage={attachments.removeImage}
                      onRemoveFile={attachments.removeFile}
                    />
                  ) : null}
                  {otherFiles.length > 0 ? (
                    <ComposerAttachmentFileList
                      files={otherFiles}
                      resolvedTheme={resolvedTheme}
                      supportsAttachmentUploads={attachments.supportsAttachmentUploads}
                      maxFileAttachmentBytes={attachments.maxFileAttachmentBytes}
                      fileStagingLimit={attachments.fileStagingLimit}
                      environmentId={environmentId}
                      attachmentDraftTarget={draftKey}
                      canOperateThread={canAttach}
                      onPreviewFile={setPreviewFileId}
                      onRemoveFile={attachments.removeFile}
                    />
                  ) : null}
                </fieldset>
              ) : null}
              <ComposerPromptEditor
                editorRef={editorRef}
                draftKey={draftKey}
                richTextEnabled={richTextEnabled}
                ariaLabel={placeholder}
                value={prompt}
                cursor={cursor}
                contextRecords={EMPTY_COMPOSER_CONTEXT_RECORDS}
                skills={[]}
                disabled={sending}
                placeholder={placeholder}
                onChange={(nextValue, nextCursor, _expanded, _adjacent, _ids, textChanged) => {
                  if (textChanged && !sending) write(nextValue);
                  setCursor(nextCursor);
                }}
                onCommandKeyDown={(key, event) => {
                  if (key !== "Enter" || event.shiftKey || event.altKey || event.isComposing) {
                    return false;
                  }
                  if (!event.metaKey && !event.ctrlKey && needsModifier) return false;
                  send();
                  return true;
                }}
                onCitationSubmitAndSend={send}
                onPaste={paste}
              />
            </div>
            <div className="flex min-w-0 items-center gap-1 px-2 pb-2">
              {canAttach ? (
                <ComposerAttachButton onOpenPicker={() => pickerRef.current?.click()} />
              ) : null}
              <div className="min-w-0 flex-1 truncate ps-2 text-xs">
                {attachments.error ? (
                  <span className="text-destructive-foreground">{attachments.error}</span>
                ) : (
                  status
                )}
              </div>
              <SendButton
                sending={sending}
                disabled={!attachments.canSend}
                label="Send"
                shortcut={
                  needsModifier
                    ? `${isMacPlatform(navigator.platform) ? "⌘" : "Ctrl+"}Enter`
                    : "Enter"
                }
              />
            </div>
          </div>
        </ComposerSurface.Host>
      </ComposerSurface.Shell>
      {expandedImage ? (
        <ExpandedImageDialog preview={expandedImage} onClose={() => setExpandedImage(null)} />
      ) : null}
      {previewFile ? (
        <ComposerFilePreviewDialog
          file={previewFile}
          onPreviewFileIdChange={setPreviewFileId}
          onRemove={attachments.removeFile}
        />
      ) : null}
    </form>
  );
}
