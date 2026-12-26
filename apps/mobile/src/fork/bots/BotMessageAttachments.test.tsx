import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ReactNode } from "react";
import { act, useContext } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";

import { BotMessageAttachments } from "./BotMessageAttachments";

vi.mock("react-native", () => ({
  View: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
}));
vi.mock("../../components/ui/AppText", () => ({
  AppText: ({ children }: { children?: ReactNode }) => <span>{children}</span>,
}));
vi.mock("../../features/threads/ThreadFeed", async () => {
  const { FilePreviewGallery } = await import("../../components/ui/FilePreviewGallery");
  type Feed = typeof import("../../features/threads/ThreadFeed");
  return {
    isImageAttachment: (attachment: Parameters<Feed["isImageAttachment"]>[0]) =>
      attachment.type === "image",
    UserMessageMedia: (props: Parameters<Feed["UserMessageMedia"]>[0]) => {
      const gallery = useContext(FilePreviewGallery);
      return props.attachments.map((image, index) => (
        <button
          key={image.id}
          onClick={() => {
            const source = gallery[index];
            if (source) props.onPressPreview({ ...source, gallery });
          }}
        >
          {image.name}
        </button>
      ));
    },
    MessageAttachmentFileCard: (props: Parameters<Feed["MessageAttachmentFileCard"]>[0]) => (
      <button data-attachment-screen={props.attachmentScreenOnly} data-thread={props.threadId}>
        {props.attachment.name}
      </button>
    ),
  };
});

it("shows names while pending and opens the confirmed image gallery and file card without a thread", () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  using _restoreGlobals = { [Symbol.dispose]: () => vi.unstubAllGlobals() };
  const container = document.createElement("div");
  const root = createRoot(container);
  using _unmount = { [Symbol.dispose]: () => act(() => root.unmount()) };
  const environmentId = EnvironmentId.make("remote");
  const onPressPreview = vi.fn();
  const props = {
    environmentId,
    messageId: "message",
    onPressPreview,
    attachments: [
      { type: "image", id: "photo", name: "photo.png", mimeType: "image/png", sizeBytes: 42 },
      { type: "image", id: "other", name: "other.png", mimeType: "image/png", sizeBytes: 42 },
      { type: "file", id: "file", name: "log.txt", mimeType: "text/plain", sizeBytes: 8 },
    ],
  } as const;
  act(() => root.render(<BotMessageAttachments {...props} pending />));
  expect(Array.from(container.querySelectorAll("span"), (span) => span.textContent)).toEqual([
    "photo.png",
    "other.png",
    "log.txt",
  ]);
  expect(container.querySelector("button")).toBeNull();

  act(() => root.render(<BotMessageAttachments {...props} pending={false} />));
  const [image, other, file] = Array.from(container.querySelectorAll("button"));
  expect([image?.textContent, other?.textContent, file?.textContent]).toEqual([
    "photo.png",
    "other.png",
    "log.txt",
  ]);
  expect(file?.getAttribute("data-attachment-screen")).toBe("true");
  expect(file?.hasAttribute("data-thread")).toBe(false);
  act(() => other!.click());
  expect(onPressPreview).toHaveBeenCalledWith(
    expect.objectContaining({
      kind: "image",
      environmentId,
      resource: expect.objectContaining({ attachmentId: "other" }),
      gallery: [
        expect.objectContaining({ name: "photo.png" }),
        expect.objectContaining({ name: "other.png" }),
      ],
    }),
  );
});
