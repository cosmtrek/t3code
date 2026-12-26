import { classifyMarkdownImageSource } from "@t3tools/client-runtime/markdown-images";
import type { AssistantCitation } from "@t3tools/contracts/assistantCitations";
import { MessageId, ThreadId, type EnvironmentId } from "@t3tools/contracts/baseSchemas";

import type { FilePreviewSource } from "../../components/ui/FilePreviewModal";
import { useMarkdownPreviewStyles } from "../../features/files/FileMarkdownPreview";
import {
  AssistantMarkdownContent,
  type MarkdownLinkHandlers,
} from "../../features/threads/ThreadFeed";
import {
  ThreadMarkdownImage,
  ThreadMarkdownImageView,
} from "../../features/threads/ThreadMarkdownImage";
import { markdownFileEmbedLabel, resolveMarkdownMediaPreview } from "../../lib/markdownMedia";
import { normalizeNativeMarkdownUrl } from "../../lib/markdownLinks";
import type { MarkdownImageRenderer } from "../../native/SelectableMarkdownText";
import { useMarkdownImageSource } from "../../native/useMarkdownImageSource";
import { useBotThreadLinkStatus } from "./useBotThreadLinkStatus";

/**
 * A bot's post, drawn as a thread draws an assistant reply: folds, images from the work thread's
 * workspace, and quoting a selection. Its files resolve through the thread the bot works in.
 */
export function BotAssistantMarkdown(props: {
  readonly markdown: string;
  readonly messageId: string;
  readonly environmentId: EnvironmentId;
  readonly botId: string;
  readonly workThreadId: string | null;
  readonly workspacePath: string;
  readonly onLinkPress: (href: string) => void;
  readonly onPressPreview: (source: FilePreviewSource) => void;
  readonly onCite: ((citation: AssistantCitation) => void) | undefined;
}) {
  const { environmentId } = props;
  const styles = useMarkdownPreviewStyles();
  const linkCustomization = useBotThreadLinkStatus(props.markdown, environmentId);
  const threadId = props.workThreadId === null ? null : ThreadId.make(props.workThreadId);
  const workspaceRoot = props.workspacePath || null;
  const media = (href: string) =>
    resolveMarkdownMediaPreview(href, {
      environmentId,
      threadId: threadId ?? undefined,
      workspaceRoot,
      imageEmbed: true,
    });
  const resolveImageSource = useMarkdownImageSource({ environmentId, threadId, workspaceRoot });
  const renderImage: MarkdownImageRenderer = (image) => {
    const preview = media(image.href);
    const direct = classifyMarkdownImageSource(image.href, workspaceRoot);
    if (direct._tag === "Direct" && preview?.kind === "image") {
      return (
        <ThreadMarkdownImageView
          uri={normalizeNativeMarkdownUrl(direct.uri)}
          sourceKey={direct.uri}
          format={/\.svg(?:[?#]|$)/i.test(direct.uri) ? "svg" : undefined}
          unavailable={false}
          alt={image.alt}
          actionsSource={preview.source.actionsSource}
          onPressPreview={props.onPressPreview}
        />
      );
    }
    if (
      preview?.kind !== "image" ||
      !("resource" in preview.source) ||
      preview.source.resource._tag !== "media-file"
    ) {
      // The renderer's own image, from `resolveImageSource`, or the link it falls back to.
      return null;
    }
    return (
      <ThreadMarkdownImage
        environmentId={preview.source.environmentId}
        resource={preview.source.resource}
        alt={image.alt}
        srcFragment={preview.source.srcFragment}
        actionsSource={preview.source.actionsSource}
        onPressPreview={props.onPressPreview}
      />
    );
  };
  const linkHandlers: MarkdownLinkHandlers = {
    onLinkPress: props.onLinkPress,
    fileContextMenu: () => undefined,
    onFileContextMenuAction: () => undefined,
    onImagePress: (href, withGallery) => {
      const preview = media(href);
      if (preview?.kind === "image") {
        props.onPressPreview(withGallery ? withGallery(preview.source) : preview.source);
      } else props.onLinkPress(href);
    },
    resolveImageSource,
    fileEmbedLabel: (href, standalone) =>
      markdownFileEmbedLabel(
        href,
        { environmentId, threadId: threadId ?? undefined, workspaceRoot },
        standalone,
      ),
    linkCustomization,
  };
  return (
    <AssistantMarkdownContent
      markdown={props.markdown}
      environmentId={environmentId}
      preserveUnresolvedThreadLinks
      // As the web bot page cites: the bot's chat stands in for the thread that owns the post.
      citationSource={{
        threadId: ThreadId.make(props.botId),
        messageId: MessageId.make(props.messageId),
      }}
      onCiteAssistantText={props.onCite}
      markdownStyles={styles}
      linkHandlers={linkHandlers}
      renderImage={renderImage}
    />
  );
}
