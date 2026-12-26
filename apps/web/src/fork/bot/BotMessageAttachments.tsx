import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ChatAttachment } from "@t3tools/contracts/chatAttachment";
import { useState } from "react";

import { useAssetUrlRefresh, useAssetUrls } from "../../assets/assetUrls";
import { ExpandedImageDialog } from "../../components/chat/ExpandedImageDialog";
import {
  buildExpandedImagePreview,
  type ExpandedImagePreview,
} from "../../components/chat/ExpandedImagePreview";
import { MEDIA_EDGE_CLASS_NAME, UserFileCard } from "../../components/chat/TimelineUserMessageRow";
import { AttachmentFilePreview } from "../../components/files/AttachmentFilePreview";
import { AttachmentImage } from "../../components/media/AttachmentImage";
import { Dialog, DialogPopup, DialogTitle } from "../../components/ui/dialog";
import { toastManager } from "../../components/ui/toast";
import { useTheme } from "../../hooks/useTheme";
import { cn } from "../../lib/utils";
import { isFileAttachment, isImageAttachment, type ChatFileAttachment } from "../../types";

function BotFileCard({
  file,
  environmentId,
  onOpen,
  pending,
}: {
  readonly file: ChatFileAttachment;
  readonly environmentId: EnvironmentId;
  readonly onOpen: (file: ChatFileAttachment) => void;
  readonly pending: boolean;
}) {
  const { resolvedTheme } = useTheme();
  const refresh = useAssetUrlRefresh(environmentId, {
    _tag: "attachment",
    attachmentId: file.id,
    fileName: file.name,
  });
  const download = async () => {
    const url = await refresh().catch(() => null);
    if (url === null) {
      toastManager.add({ type: "error", title: `Could not download ${file.name}` });
      return;
    }
    const link = document.createElement("a");
    link.href = url;
    link.download = file.name;
    link.click();
  };
  return (
    <UserFileCard
      file={pending ? { ...file, downloadable: false } : file}
      presentation={{ resolvedTheme, onFileOpen: onOpen, onFileDownload: download }}
    />
  );
}

export function BotMessageAttachments({
  attachments,
  environmentId,
  hasText,
  pending,
}: {
  readonly attachments: ReadonlyArray<ChatAttachment>;
  readonly environmentId: EnvironmentId;
  readonly hasText: boolean;
  readonly pending: boolean;
}) {
  const [expanded, setExpanded] = useState<ExpandedImagePreview | null>(null);
  const [filePreview, setFilePreview] = useState<ChatFileAttachment | null>(null);
  const images = attachments.filter(isImageAttachment);
  const files = attachments.filter(isFileAttachment);
  const urls = useAssetUrls(
    environmentId,
    pending ? [] : images.map(({ id }) => ({ _tag: "attachment", attachmentId: id })),
  );
  const imagesWithPreviews = images.map((image, index) => ({
    ...image,
    ...(urls[index] ? { previewUrl: urls[index] } : {}),
  }));
  const singleImage = images.length === 1;

  return (
    <div className={cn("flex min-w-0 flex-col items-end gap-1", hasText && "mt-2")}>
      {images.length > 0 ? (
        <div
          className={cn(
            "grid max-w-full",
            singleImage
              ? MEDIA_EDGE_CLASS_NAME
              : cn(
                  MEDIA_EDGE_CLASS_NAME,
                  "w-80 gap-px overflow-hidden rounded-2xl bg-foreground/8",
                  images.length === 2
                    ? "auto-rows-[12rem] grid-cols-2"
                    : images.length === 3
                      ? "auto-rows-[calc(6rem-0.5px)] grid-cols-[3fr_2fr]"
                      : "auto-rows-[6rem] grid-cols-2",
                ),
            singleImage && "overflow-hidden rounded-2xl",
          )}
        >
          {imagesWithPreviews.map((image, index) => (
            <div
              key={image.id}
              className={cn(
                "overflow-hidden bg-background",
                images.length === 3 && index === 0 && "row-span-2",
                images.length > 3 &&
                  images.length % 2 === 1 &&
                  index === images.length - 1 &&
                  "col-span-2",
              )}
            >
              {image.previewUrl ? (
                <button
                  type="button"
                  className="block h-full w-full cursor-zoom-in"
                  aria-label={`Preview ${image.name}`}
                  onClick={() =>
                    setExpanded(buildExpandedImagePreview(imagesWithPreviews, image.id))
                  }
                >
                  <AttachmentImage
                    name={image.name}
                    mimeType={image.mimeType}
                    src={image.previewUrl}
                    alt={image.name}
                    decoding="async"
                    loading="lazy"
                    className={cn(
                      "block transform-gpu",
                      singleImage
                        ? "h-48 w-auto min-w-24 max-w-full object-contain"
                        : "size-full object-cover",
                    )}
                  />
                </button>
              ) : (
                <div
                  className={cn(
                    "flex min-h-[72px] items-center justify-center px-2 py-3 text-center text-2xs text-muted-foreground/70",
                    singleImage ? "h-48 w-64 max-w-full" : "h-full",
                  )}
                >
                  {image.name}
                </div>
              )}
            </div>
          ))}
        </div>
      ) : null}
      {files.map((file) => (
        <BotFileCard
          key={file.id}
          file={file}
          environmentId={environmentId}
          pending={pending}
          onOpen={setFilePreview}
        />
      ))}
      {expanded ? (
        <ExpandedImageDialog preview={expanded} onClose={() => setExpanded(null)} />
      ) : null}
      {filePreview ? (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open) setFilePreview(null);
          }}
        >
          <DialogPopup
            className="h-[min(85vh,52rem)] max-w-4xl overflow-hidden"
            showCloseButton={false}
          >
            <DialogTitle className="sr-only">{filePreview.name}</DialogTitle>
            <AttachmentFilePreview
              name={filePreview.name}
              mimeType={filePreview.mimeType}
              sizeBytes={filePreview.sizeBytes}
              asset={{ environmentId, attachmentId: filePreview.id }}
              onClose={() => setFilePreview(null)}
            />
          </DialogPopup>
        </Dialog>
      ) : null}
    </div>
  );
}
