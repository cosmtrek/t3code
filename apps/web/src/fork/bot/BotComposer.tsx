import { appendWidgetDraft } from "../ui/botHtmlBridge";
import type { AssistantCitation } from "@t3tools/contracts/assistantCitations";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { matchComposerThreadItems } from "@t3tools/client-runtime/composerThreadItems";
import { composerRequiresModifier } from "@t3tools/client-runtime/composer-shortcut-context";
import { useMessages } from "gt-react";
import { showBotComposerStop, useBotComposerStop } from "@t3tools/fork-client/botComposerStop";
import {
  useEffect,
  useId,
  useImperativeHandle,
  useRef,
  useState,
  type ClipboardEvent,
  type ReactNode,
  type Ref,
} from "react";
import { StopGenerationButton } from "../../components/chat/ComposerPrimaryActions";

import {
  ComposerCommandMenu,
  type ComposerCommandItem,
} from "../../components/chat/ComposerCommandMenu";
import { ComposerCommandMenuLayer } from "../../components/chat/ComposerCommandMenuLayer";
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
  extendReplacementRangeForTrailingSpace,
  formatAssistantCitationForComposer,
  replaceTextRange,
} from "../../composer-logic";
import { threadOpens } from "../../state/threadOpens";
import { useClientSettings } from "../../hooks/useSettings";
import { useTheme } from "../../hooks/useTheme";
import { configuredHostedAppUrl } from "../../hostedPairing";
import type { AssistantCitationSourceAnchor } from "../../lib/assistantTextSelection";
import { cn, isMacPlatform } from "../../lib/utils";
import { useVisibleThreadShells } from "../../state/entities";
import { useLinkedEnvironments } from "../../state/peerLinks";
import { useThreadSearch } from "../../state/queries";
import { SendButton } from "../inbox/ReplyBox";
import {
  botThreadMentionTriggerKey,
  detectBotThreadMentionTrigger,
  insertBotThreadMention,
  stepBotThreadMentionHighlight,
  type BotThreadMentionTrigger,
} from "./botThreadMentions";
import {
  botComposerDraftId,
  type SendBotMessage,
  useBotComposerAttachments,
} from "./useBotComposerAttachments";

export interface BotComposerHandle {
  /** Puts the citation at the caret and opens its comment beside the cited text, as a thread does. */
  cite: (citation: AssistantCitation, sourceAnchor?: AssistantCitationSourceAnchor) => boolean;
  fillDraft: (text: string) => boolean;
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
  workingSince,
  onStop,
  onSend,
}: {
  readonly ref: Ref<BotComposerHandle>;
  readonly environmentId: EnvironmentId;
  readonly botId: string;
  readonly placeholder: string;
  readonly status?: ReactNode;
  readonly workingSince: string | null;
  readonly onStop?: () => void;
  readonly onSend: SendBotMessage;
}) {
  const formRef = useRef<HTMLFormElement>(null);
  const editorRef = useRef<ComposerPromptEditorHandle>(null);
  const pickerRef = useRef<HTMLInputElement>(null);
  const draftKey = botComposerDraftId(environmentId, botId);
  const attachments = useBotComposerAttachments(environmentId, draftKey, editorRef, onSend);
  const { draft, sending, canAttach, canOperate } = attachments;
  const { prompt, images, files } = draft;
  const hasDraftContent =
    prompt.trim() !== "" ||
    images.length > 0 ||
    files.length > 0 ||
    attachments.preparingImages.length > 0;
  const stop = useBotComposerStop(workingSince, canOperate ? onStop : undefined);
  const showStop =
    onStop !== undefined && showBotComposerStop(workingSince, hasDraftContent, stop.phase);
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
  const [composerMenuAnchor, setComposerMenuAnchor] = useState<HTMLDivElement | null>(null);
  const [mentionTrigger, setMentionTrigger] = useState<BotThreadMentionTrigger | null>(null);
  const [dismissedTriggerKey, setDismissedTriggerKey] = useState<string | null>(null);
  const [highlightedItemId, setHighlightedItemId] = useState<string | null>(null);
  const mentionListId = useId();
  const sendShortcut = useClientSettings((settings) => settings.sendShortcut);
  const richTextEnabled = useClientSettings((settings) => settings.composerRichTextEnabled);
  const needsModifier = composerRequiresModifier(sendShortcut, prompt);
  const write = (next: string) => useComposerDraftStore.getState().setPrompt(draftKey, next);

  const activeMentionTrigger =
    mentionTrigger !== null && dismissedTriggerKey !== botThreadMentionTriggerKey(mentionTrigger)
      ? mentionTrigger
      : null;
  const mentionQuery = activeMentionTrigger?.query ?? "";
  // Threads need a query, as in the chat composer, so a bare `@` opens nothing.
  const mentionMenuOpen =
    !sending && activeMentionTrigger !== null && mentionQuery.trim().length > 0;
  const threadShells = useVisibleThreadShells(mentionMenuOpen);
  const linkedEnvironments = useLinkedEnvironments(environmentId);
  // Mounts older settled threads matching the mention, which shells may leave out.
  useThreadSearch(
    mentionMenuOpen ? [environmentId, ...linkedEnvironments.keys()] : [],
    mentionQuery,
    { titlesOnly: true },
  );
  const [now] = useState(() => Date.now());
  const messages = useMessages();
  const mentionItems: ComposerCommandItem[] = mentionMenuOpen
    ? matchComposerThreadItems(
        {
          shells: threadShells,
          environmentId,
          linkedEnvironments,
          excludeThreadId: null,
          query: mentionQuery,
          now,
          threadOpens,
        },
        messages,
      )
    : [];
  const activeMentionItemId = mentionItems.some((item) => item.id === highlightedItemId)
    ? highlightedItemId
    : (mentionItems[0]?.id ?? null);

  const selectMentionItem = (item: ComposerCommandItem) => {
    if (item.type !== "thread" || sending) return;
    const editor = editorRef.current;
    const snapshot = editor?.readSnapshot();
    const currentText = snapshot?.value ?? prompt;
    const currentTrigger =
      (snapshot ? detectBotThreadMentionTrigger(snapshot.value, snapshot.expandedCursor) : null) ??
      activeMentionTrigger;
    if (!currentTrigger) return;
    const inserted = insertBotThreadMention(
      currentText,
      currentTrigger,
      {
        environmentId: item.thread.environmentId,
        threadId: item.thread.threadId,
        title: item.label,
      },
      configuredHostedAppUrl(),
    );
    write(inserted.text);
    setCursor(inserted.collapsedCursor);
    setMentionTrigger(null);
    setDismissedTriggerKey(null);
    setHighlightedItemId(null);
    editor?.focus();
  };

  const send = () => {
    const sent = attachments.send();
    if (sent && images.length === 0 && files.length === 0) setCursor(0);
    if (sent) {
      setMentionTrigger(null);
      setDismissedTriggerKey(null);
      setHighlightedItemId(null);
    }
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
    fillDraft: (text) => {
      const editor = editorRef.current;
      if (!editor || sending) return false;
      const value = appendWidgetDraft(editor.readSnapshot().value, text);
      editor.requestSelectionRange(value, { start: value.length, end: value.length });
      write(value);
      requestAnimationFrame(() => editorRef.current?.focus());
      return true;
    },
    cite: (citation, sourceAnchor) => {
      const editor = editorRef.current;
      if (!editor || sending) return false;
      const snapshot = editor.readSnapshot();
      const at = snapshot.expandedCursor;
      const text = formatAssistantCitationForComposer(citation);
      const before = at > 0 && !/\s/.test(snapshot.value[at - 1] ?? "");
      const end = extendReplacementRangeForTrailingSpace(snapshot.value, at, text);
      const next = replaceTextRange(snapshot.value, at, end, before ? ` ${text}` : text);
      if (!sourceAnchor) {
        editor.requestSelectionRange(next.text, { start: next.cursor, end: next.cursor });
        write(next.text);
        requestAnimationFrame(() => editorRef.current?.focus());
        return true;
      }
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
      ref={formRef}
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
        onPickFiles={(files) => {
          void attachments.addAttachments(files).then(() => editorRef.current?.focus());
        }}
      />
      <ComposerSurface.Shell
        ref={setComposerMenuAnchor}
        data-chat-composer-form="true"
        className="max-w-none"
      >
        <ComposerSurface.Host
          data-chat-composer-main-surface="true"
          className={cn(dragActive && "bg-accent/45 ring-1 ring-inset ring-primary/70")}
        >
          {/* p-px matches ComposerSurface.Main's inset in the thread composer, so both cards are equally tall. */}
          <div className="relative z-10 flex flex-col p-px">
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
                onChange={(nextValue, nextCursor, expandedCursor, _adjacent, _ids, textChanged) => {
                  if (textChanged && !sending) write(nextValue);
                  setCursor(nextCursor);
                  setMentionTrigger(detectBotThreadMentionTrigger(nextValue, expandedCursor));
                }}
                onCommandKeyDown={(key, event) => {
                  if (mentionMenuOpen) {
                    if (key === "Escape" && !event.isComposing && event.keyCode !== 229) {
                      setDismissedTriggerKey(botThreadMentionTriggerKey(activeMentionTrigger));
                      return true;
                    }
                    if (
                      !event.shiftKey &&
                      !event.altKey &&
                      !event.metaKey &&
                      !event.ctrlKey &&
                      !event.isComposing
                    ) {
                      if ((key === "ArrowDown" || key === "ArrowUp") && mentionItems.length > 0) {
                        setHighlightedItemId(
                          stepBotThreadMentionHighlight(mentionItems, activeMentionItemId, key),
                        );
                        return true;
                      }
                      if (key === "Enter" || key === "Tab") {
                        const selected =
                          mentionItems.find((item) => item.id === activeMentionItemId) ??
                          mentionItems[0];
                        if (selected) {
                          selectMentionItem(selected);
                          return true;
                        }
                      }
                    }
                  }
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
                  <span className="text-error-foreground">{attachments.error}</span>
                ) : (
                  status
                )}
              </div>
              {showStop ? (
                <StopGenerationButton
                  stopPhase={stop.phase}
                  canOperateThread={canOperate}
                  insidePendingAction={false}
                  stopShortcutLabel={null}
                  preserveComposerFocusOnPointerDown
                  onStop={stop.requestStop}
                  labels={
                    stop.phase === "pending"
                      ? { accessible: "Stopping", tooltip: "Stopping…" }
                      : { accessible: "Stop", tooltip: "Interrupt" }
                  }
                />
              ) : (
                <span
                  className="contents"
                  onClickCapture={(event) => {
                    if (stop.phase === "landed") event.preventDefault();
                  }}
                >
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
                </span>
              )}
            </div>
          </div>
        </ComposerSurface.Host>
      </ComposerSurface.Shell>
      {mentionMenuOpen ? (
        <ComposerCommandMenuLayer anchor={composerMenuAnchor}>
          <ComposerCommandMenu
            listId={mentionListId}
            composerFormRef={formRef}
            items={mentionItems}
            resolvedTheme={resolvedTheme}
            isLoading={false}
            triggerKind="path"
            emptyStateText="No matching threads."
            activeItemId={activeMentionItemId}
            onHighlightedItemChange={setHighlightedItemId}
            onSelect={selectMentionItem}
            onDismiss={() => {
              if (activeMentionTrigger) {
                setDismissedTriggerKey(botThreadMentionTriggerKey(activeMentionTrigger));
              }
            }}
          />
        </ComposerCommandMenuLayer>
      ) : null}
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
