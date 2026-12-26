import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ChatAttachment } from "@t3tools/contracts/chatAttachment";
import { View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { FilePreviewGallery } from "../../components/ui/FilePreviewGallery";
import type { FilePreviewSource } from "../../components/ui/FilePreviewModal";
import {
  isImageAttachment,
  MessageAttachmentFileCard,
  UserMessageMedia,
} from "../../features/threads/ThreadFeed";
import { remoteAttachmentImageSource } from "../../lib/filePreviewGallery";

const noPlayback = () => undefined;

export function BotMessageAttachments(props: {
  readonly messageId: string;
  readonly environmentId: EnvironmentId;
  readonly attachments: ReadonlyArray<ChatAttachment>;
  readonly pending: boolean;
  readonly onPressPreview: (source: FilePreviewSource) => void;
}) {
  const { attachments, environmentId, onPressPreview } = props;
  if (props.pending) {
    return attachments.map((attachment) => (
      <Text key={attachment.id} className="self-end text-xs text-foreground-muted">
        {attachment.name}
      </Text>
    ));
  }
  const images = attachments.filter(isImageAttachment);
  return (
    <>
      {images.length > 0 ? (
        <View style={{ width: 320, maxWidth: "100%" }}>
          <FilePreviewGallery
            value={images.map((image) =>
              remoteAttachmentImageSource(environmentId, image.id, image),
            )}
          >
            <UserMessageMedia
              messageId={props.messageId}
              environmentId={environmentId}
              attachments={images}
              pendingAttachments={[]}
              onPressPreview={onPressPreview}
              onPlaybackStart={noPlayback}
            />
          </FilePreviewGallery>
        </View>
      ) : null}
      {attachments.map((attachment) =>
        attachment.type === "file" && !isImageAttachment(attachment) ? (
          <MessageAttachmentFileCard
            key={attachment.id}
            environmentId={environmentId}
            attachment={{ ...attachment, type: "file" }}
            onPressPreview={onPressPreview}
            onPlaybackStart={noPlayback}
            standaloneFile
            attachmentScreenOnly
          />
        ) : null,
      )}
    </>
  );
}
