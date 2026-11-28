import { parseScopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  EnvironmentId,
  ProviderInstanceId,
  ThreadId,
  type ChatAttachment,
} from "@t3tools/contracts";
import type { BotChatMessage, BotDetail } from "@t3tools/fork-client/bots";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import "~/index.css";
import { act, render } from "../../../test/render";
import { clearComposerDraftsEnvironment, useComposerDraftStore } from "../../composerDraftStore";
import {
  refreshExpiredAttachmentUploads,
  startAttachmentUpload,
  useAttachmentUploadStore,
} from "../../lib/attachmentUploadQueue";
import { forkRequest } from "../forkApiAccess";
import { BotChat } from "./BotsPage";
import { botComposerDraftId } from "./useBotComposerAttachments";

vi.mock("../forkApiAccess", () => ({
  forkRequest: vi.fn(),
  subscribeForkEvents: () => () => {},
}));

vi.mock(import("../../state/session"), async (original) => ({
  ...(await original()),
  readEnvironmentScope: () => true,
  useEnvironmentScope: () => true,
}));

vi.mock("../../state/server", async (original) => {
  const { Atom } = await import("effect/reactivity");
  return {
    ...(await original<typeof import("../../state/server")>()),
    environmentServerConfigsAtom: Atom.make(
      new Map([
        [
          "bot-attachment-test",
          { environment: { capabilities: { fileAttachments: { maxUploadBytes: 4096 } } } },
        ],
      ]),
    ),
  };
});

vi.mock(import("../../lib/attachmentUploadQueue"), async (original) => ({
  ...(await original()),
  refreshExpiredAttachmentUploads: vi.fn(),
  releaseDraftAttachments: vi.fn(),
  startAttachmentUpload: vi.fn(),
}));

vi.mock(import("../../assets/assetUrls"), async (original) => ({
  ...(await original()),
  useAssetUrls: (_environment, resources) =>
    resources.map(
      () =>
        "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=",
    ),
}));

const environmentId = EnvironmentId.make("bot-attachment-test");
const createdAt = "2026-11-28T10:00:00Z";
const uploadedFile = {
  type: "file",
  id: "pending-file",
  name: "notes.txt",
  mimeType: "text/plain",
  sizeBytes: 5,
} satisfies ChatAttachment;

function botDetail(botId: string, chat: ReadonlyArray<BotChatMessage>): BotDetail {
  return {
    workspacePath: "/workspace",
    bot: {
      id: botId,
      name: botId,
      modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "test" },
      workThreadId: null,
      paused: false,
      settings: {
        turnsPerDay: 10,
        maxThreads: 2,
        runtimeMode: "auto",
        threadModel: null,
        connectors: {},
      },
      lastTurnDay: null,
      turnsToday: 0,
    },
    role: "",
    workingSince: null,
    activity: null,
    chat,
    notebook: { items: [], threads: [], routines: [], memory: [] },
    questions: [],
    notesPath: "/workspace/notes",
    notes: [],
    skills: [],
    connectors: [],
  };
}

function setup(botId: string) {
  const key = botComposerDraftId(environmentId, botId);
  useComposerDraftStore.getState().clearDraftThread(key);
  useAttachmentUploadStore.setState({ uploadsByImageId: {} });
  vi.mocked(startAttachmentUpload).mockReset();
  vi.mocked(refreshExpiredAttachmentUploads).mockReset().mockResolvedValue();
  const send = vi.fn<() => Promise<{ messageId: string }>>();
  const messages: BotChatMessage[] = [];
  vi.mocked(forkRequest)
    .mockReset()
    .mockImplementation(async (_environment, path) => {
      if (path === "/bots/send") return send();
      return botDetail(botId, [...messages]);
    });
  return { messages, send };
}

function transferFile() {
  const data = new DataTransfer();
  data.items.add(new File(["notes"], uploadedFile.name, { type: uploadedFile.mimeType }));
  return data;
}

it("blocks a file-only send during upload and posts the uploaded attachment", async () => {
  const botId = "file-only";
  const { messages, send } = setup(botId);
  send.mockImplementation(async () => {
    messages.push({
      id: "sent",
      role: "user",
      text: "",
      createdAt,
      turnRunId: null,
      attachments: [{ ...uploadedFile, id: "claimed-file" }],
    });
    return { messageId: "sent" };
  });
  await using screen = await render(<BotChat environmentId={environmentId} botId={botId} />);
  const button = screen.getByRole("button", { name: "Send", exact: true });
  const editor = screen.getByRole("textbox", { name: `Message ${botId}` });
  await expect.element(button).toBeDisabled();

  await expect.element(editor).toBeVisible();
  await act(() =>
    editor.element().dispatchEvent(
      new ClipboardEvent("paste", {
        clipboardData: transferFile(),
        bubbles: true,
        cancelable: true,
      }),
    ),
  );
  await expect.element(screen.getByRole("button", { name: uploadedFile.name })).toBeVisible();
  await vi.waitFor(() => expect(startAttachmentUpload).toHaveBeenCalled());
  const [{ image }] = vi.mocked(startAttachmentUpload).mock.calls[0]!;
  await act(() =>
    useAttachmentUploadStore.setState({
      uploadsByImageId: { [image.id]: { status: "uploading", progress: 0, environmentId } },
    }),
  );
  await expect.element(button).toBeDisabled();
  await act(() => editor.element().closest("form")!.requestSubmit());
  expect(send).not.toHaveBeenCalled();

  await act(() =>
    useAttachmentUploadStore.setState({
      uploadsByImageId: {
        [image.id]: { status: "ready", attachmentId: uploadedFile.id, environmentId },
      },
    }),
  );
  await expect.element(button).toBeEnabled();
  await button.click();
  await expect.element(screen.getByRole("button", { name: "Preview notes.txt" })).toBeVisible();
  expect(forkRequest).toHaveBeenCalledWith(environmentId, "/bots/send", {
    method: "POST",
    body: { botId, text: "", attachments: [uploadedFile] },
  });
});

it("keeps a failed attachment send in its bot draft across bot switches", async () => {
  const botId = "send-failure";
  const { send } = setup(botId);
  send
    .mockRejectedValueOnce(new Error("Connection lost"))
    .mockResolvedValue({ messageId: "retried" });
  const chat = (id: string) => <BotChat key={id} environmentId={environmentId} botId={id} />;
  await using screen = await render(chat(botId));
  const editor = screen.getByRole("textbox", { name: `Message ${botId}` });
  await editor.fill("Read this");
  await expect.element(editor).toHaveTextContent("Read this");
  await act(() =>
    editor.element().dispatchEvent(
      new DragEvent("drop", {
        dataTransfer: transferFile(),
        bubbles: true,
        cancelable: true,
      }),
    ),
  );
  await vi.waitFor(() => expect(startAttachmentUpload).toHaveBeenCalled());
  const [{ image }] = vi.mocked(startAttachmentUpload).mock.calls[0]!;
  await act(() =>
    useAttachmentUploadStore.setState({
      uploadsByImageId: {
        [image.id]: { status: "ready", attachmentId: uploadedFile.id, environmentId },
      },
    }),
  );
  await screen.getByRole("button", { name: "Send", exact: true }).click();
  await expect.element(screen.getByText("Connection lost")).toBeVisible();
  await expect.element(screen.getByText("Not sent", { exact: true })).not.toBeInTheDocument();
  await screen.rerender(chat("other-bot"));
  await expect.element(screen.getByRole("button", { name: "Send", exact: true })).toBeDisabled();
  await screen.rerender(chat(botId));
  await expect.element(editor).toHaveTextContent("Read this");
  await expect.element(screen.getByRole("button", { name: uploadedFile.name })).toBeVisible();
  await screen.getByRole("button", { name: "Send", exact: true }).click();
  await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(2));
  const requests = vi.mocked(forkRequest).mock.calls.filter(([, path]) => path === "/bots/send");
  expect(requests.at(-1)?.[2]?.body).toEqual({
    botId,
    text: "Read this",
    attachments: [uploadedFile],
  });
  expect(refreshExpiredAttachmentUploads).toHaveBeenCalledTimes(2);
});

it("opens the shared image preview for an image in a received user message", async () => {
  const botId = "image-message";
  const { messages } = setup(botId);
  messages.push({
    id: "with-image",
    role: "user",
    text: "Look here",
    createdAt,
    turnRunId: null,
    attachments: [
      {
        type: "image",
        id: "claimed-image",
        name: "photo.png",
        mimeType: "image/png",
        sizeBytes: 68,
      },
    ],
  });
  await using screen = await render(<BotChat environmentId={environmentId} botId={botId} />);
  await expect.element(screen.getByRole("img", { name: "photo.png" })).toBeVisible();
  await screen.getByRole("button", { name: "Preview photo.png" }).click();
  await expect.element(page.getByRole("dialog")).toBeVisible();
});

it("keeps the bot draft out of thread environment cleanup", () => {
  const target = botComposerDraftId(environmentId, "key:with:colons");
  const thread = scopeThreadRef(environmentId, ThreadId.make("bot-draft-test-thread"));
  const store = useComposerDraftStore.getState();
  store.setPrompt(target, "Bot draft");
  store.setPrompt(thread, "Thread draft");
  expect(parseScopedThreadKey(target)).toBeNull();
  clearComposerDraftsEnvironment(environmentId);
  expect(store.getComposerDraft(thread)).toBeNull();
  expect(store.getComposerDraft(target)?.prompt).toBe("Bot draft");
  store.clearDraftThread(target);
});
