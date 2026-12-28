import { RegistryContext } from "@effect/atom-react";
import { parseScopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ChatAttachment } from "@t3tools/contracts/chatAttachment";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ForkEvent } from "@t3tools/fork-client/sse";
import type { BotChatMessage, BotDetail } from "@t3tools/fork-client/bots";
import { collectAssistantCitations } from "@t3tools/shared/assistantCitations";
import { DEFAULT_RESOLVED_KEYBINDINGS } from "@t3tools/shared/keybindings";
import { formatThreadLink } from "@t3tools/shared/threadLinks";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { act, render } from "../../../test/render";
import * as longLivedAssetUrls from "../../assets/longLivedAssetUrls";
import { clearComposerDraftsEnvironment, useComposerDraftStore } from "../../composerDraftStore";
import { SharedTooltipProvider } from "../../components/ui/shared-tooltip";
import {
  refreshExpiredAttachmentUploads,
  startAttachmentUpload,
  useAttachmentUploadStore,
} from "../../lib/attachmentUploadQueue";
import { forkRequest } from "../forkApiAccess";
import { isMacPlatform } from "../../lib/utils";
import { makeThreadFixture } from "../../test-fixtures";
import { useThreadShell } from "../../state/entities";
import { useEnvironmentShellStatus } from "../../state/shell";
import { environmentThreadShells } from "../../state/threads";
import { formatDayAwareTimestamp, formatShortTimestamp } from "../../timestampFormat";
import { BotChat } from "./BotsPage";
import { botComposerDraftId } from "./useBotComposerAttachments";
import {
  BOT_PANEL_WIDTH_STORAGE_KEY,
  botWorkspaceKey,
  useBotWorkspaceStore,
} from "./botWorkspaceStore";

const forkListeners = new Set<(event: ForkEvent) => void>();
vi.mock("../forkApiAccess", () => ({
  forkRequest: vi.fn(),
  useForkAccess: () => ({
    httpBase: `${location.origin}/api/fork`,
    query: { wsTicket: "reusable-ticket" },
    credentials: false,
  }),
  subscribeForkEvents: (_environmentId: EnvironmentId, listener: (event: ForkEvent) => void) => {
    forkListeners.add(listener);
    return () => forkListeners.delete(listener);
  },
}));

vi.mock(import("../../state/entities"), async (original) => {
  const actual = await original();
  return { ...actual, useThreadShell: vi.fn(actual.useThreadShell) };
});

vi.mock(import("../../state/shell"), async (original) => {
  const actual = await original();
  return { ...actual, useEnvironmentShellStatus: vi.fn(actual.useEnvironmentShellStatus) };
});

vi.mock("../EmbeddedThreadChat", () => ({
  EmbeddedThreadChat: ({ threadRef }: { threadRef: { threadId: string } }) => (
    <div data-side-chat-pane={threadRef.threadId}>Embedded {threadRef.threadId}</div>
  ),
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
    primaryServerKeybindingsAtom: Atom.make(DEFAULT_RESOLVED_KEYBINDINGS),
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

vi.mock(import("../../assets/longLivedAssetUrls"), { spy: true });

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
        runtimeMode: "auto",
        threadModel: null,
        memoryModel: null,
        connectors: {},
      },
      lastTurnDay: null,
      turnsToday: 0,
    },
    instructions: "",
    workingSince: null,
    activity: null,
    chat,
    items: [],
    threads: [],
    routines: [],
    memory: {
      path: "/workspace/memory",
      fileCount: 0,
      updatedAt: null,
      threadId: null,
      lastRun: null,
    },
    questions: [],
    skills: [],
    connectors: [],
  };
}

function setup(botId: string, overrides: Partial<BotDetail> = {}) {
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
      if (path === "/bots/send") {
        const receipt = await send();
        for (const listener of forkListeners) listener({ type: "bots", botId, scope: "chat" });
        return receipt;
      }
      return { ...botDetail(botId, [...messages]), ...overrides };
    });
  return { messages, send };
}

it.each(["split", "embedded"] as const)("loads %s bot profiles only when needed", async (kind) => {
  const botId = `profile-${kind}`;
  const instructions = "Watch CI.";
  const detail = botDetail(botId, []);
  const {
    bot: { settings, lastTurnDay, turnsToday, ...header },
    instructions: _emptyInstructions,
    items,
    threads,
    routines,
    memory,
    skills,
    connectors,
    ...chat
  } = detail;
  setup(botId);
  vi.mocked(forkRequest).mockImplementation(async (_environment, path) => {
    if (path.startsWith("/bots/profile?")) {
      if (kind === "embedded") throw new Error("An embedded workspace needs no profile request.");
      return {
        bot: { settings, lastTurnDay, turnsToday },
        instructions,
        items,
        threads,
        routines,
        memory,
        skills,
        connectors,
      };
    }
    return kind === "embedded" ? { ...detail, instructions } : { ...chat, bot: header };
  });

  await page.viewport(1024, 768);
  await using screen = await render(<BotChat environmentId={environmentId} botId={botId} />);
  const title = screen.getByRole("button", { name: botId, exact: true });
  await expect.element(title).toBeVisible();
  const profileReads = () =>
    vi.mocked(forkRequest).mock.calls.filter(([, path]) => path.startsWith("/bots/profile?"));
  expect(forkRequest).toHaveBeenCalledWith(
    environmentId,
    `/bots/bot?botId=${botId}&view=chat`,
    expect.anything(),
  );
  expect(profileReads()).toHaveLength(0);
  await title.click();
  await expect
    .element(screen.getByRole("tab", { name: "Profile" }))
    .toHaveAttribute("aria-selected", "true");
  await expect.element(screen.getByText(instructions)).toBeVisible();
  expect(profileReads()).toHaveLength(kind === "split" ? 1 : 0);
});

it.each([1024, 1440])("toggles Workspace from one spot at %ipx", async (width) => {
  const botId = `panel-${width}`;
  const storageKey = "t3code:bots-workspace";
  const previous = localStorage.getItem(storageKey);
  using _restore = {
    [Symbol.dispose]: () => {
      if (previous === null) localStorage.removeItem(storageKey);
      else localStorage.setItem(storageKey, previous);
    },
  };
  localStorage.setItem(storageKey, "hidden");
  setup(botId);
  await page.viewport(width, 900);
  await using screen = await render(
    <SharedTooltipProvider>
      <div className="relative flex h-dvh">
        <BotChat environmentId={environmentId} botId={botId} />
      </div>
    </SharedTooltipProvider>,
  );
  const toggle = screen.getByRole("button", { name: "Toggle right panel" });
  const workspace = screen.getByRole("tablist", { name: "Workspace" });
  const title = screen.getByRole("button", { name: botId, exact: true });
  await expect.element(toggle).toBeEnabled();
  await expect.element(workspace).not.toBeInTheDocument();
  const box = toggle.element().getBoundingClientRect().toJSON();
  const mac = isMacPlatform(navigator.platform);
  const shortcut = mac ? "⌥⌘B" : "Ctrl+Alt+B";
  await userEvent.hover(toggle);
  await expect
    .element(page.getByText(`Toggle right panel (${shortcut})`, { exact: true }))
    .toBeVisible();

  // Desktop drag regions ignore z-index, so the toggle only takes clicks inside a header.
  expect(toggle.element().closest("header")).not.toBeNull();
  await toggle.click();
  await expect.element(workspace).toBeVisible();
  await expect.element(toggle).toHaveAttribute("aria-pressed", "true");
  expect(toggle.element().getBoundingClientRect().toJSON()).toEqual(box);
  expect(toggle.element().closest("header")).not.toBeNull();

  await screen.getByRole("tab", { name: "Work" }).click();
  if (width < 1280) {
    // On narrow viewports, clicking the backdrop behind the overlay closes it cleanly.
    const backdrop = document.querySelector<HTMLElement>("[data-bot-workspace-backdrop]")!;
    expect(backdrop).not.toBeNull();
    backdrop.click();
    await expect.element(workspace).not.toBeInTheDocument();
  }
  await title.click();
  await expect
    .element(screen.getByRole("tab", { name: "Profile" }))
    .toHaveAttribute("aria-selected", "true");
  if (width >= 1280) {
    await title.click();
    await expect.element(title).toHaveAttribute("aria-expanded", "true");
    await expect.element(toggle).toHaveAttribute("aria-pressed", "true");
  }

  const mod = mac ? "Meta" : "Control";
  await userEvent.keyboard(`{${mod}>}{Alt>}b{/Alt}{/${mod}}`);
  await expect.element(workspace).not.toBeInTheDocument();
  await expect.element(toggle).toBeVisible();
  await expect.element(toggle).toHaveAttribute("aria-pressed", "false");
  expect(toggle.element().getBoundingClientRect().toJSON()).toEqual(box);

  await userEvent.keyboard(`{${mod}>}{Alt>}b{/Alt}{/${mod}}`);
  await expect.element(workspace).toBeVisible();
  await toggle.click();
  await expect.element(workspace).not.toBeInTheDocument();
  await expect.element(toggle).toBeVisible();
  await title.click();
  await expect
    .element(screen.getByRole("tab", { name: "Profile" }))
    .toHaveAttribute("aria-selected", "true");
});

it("pauses and applies changes in folding Settings", async () => {
  const botId = "inline-settings";
  const widthKey = BOT_PANEL_WIDTH_STORAGE_KEY;
  const previousWidth = localStorage.getItem(widthKey);
  using _restoreWidth = {
    [Symbol.dispose]: () => {
      if (previousWidth === null) localStorage.removeItem(widthKey);
      else localStorage.setItem(widthKey, previousWidth);
    },
  };
  localStorage.setItem(widthKey, JSON.stringify({ overview: 300, detail: 560 }));
  setup(botId);
  let paused = false;
  let turnsPerDay = 10;
  vi.mocked(forkRequest).mockImplementation(async (_environment, path, options) => {
    const body = options?.body;
    if (path === "/bots/pause") {
      paused = (body as { paused: boolean }).paused;
      return {};
    }
    if (path === "/bots/settings") {
      const budget = (body as { settings: { turnsPerDay: number } }).settings.turnsPerDay;
      if (budget === 12) throw new Error("Could not save the turn limit.");
      turnsPerDay = budget;
      return {};
    }
    const detail = botDetail(botId, []);
    return {
      ...detail,
      bot: { ...detail.bot, paused, settings: { ...detail.bot.settings, turnsPerDay } },
    };
  });
  await page.viewport(1440, 900);
  await using screen = await render(
    <div className="relative flex h-dvh">
      <BotChat environmentId={environmentId} botId={botId} />
    </div>,
  );
  await screen.getByRole("button", { name: botId, exact: true }).click();
  const fold = screen.getByRole("button", { name: "Settings", exact: true });
  const budget = screen.getByLabelText("turns a day", { exact: true });
  await expect.element(fold).toHaveAttribute("aria-expanded", "false");
  await expect.element(budget).not.toBeInTheDocument();
  await expect.element(screen.getByRole("heading", { name: "Connectors" })).toBeVisible();
  await expect.element(screen.getByRole("switch", { name: "Pause bot" })).not.toBeInTheDocument();
  await expect.element(screen.getByRole("button", { name: "Delete bot" })).not.toBeInTheDocument();
  await fold.click();
  await expect.element(fold).toHaveAttribute("aria-expanded", "true");
  await screen.getByRole("tab", { name: "Work" }).click();
  await screen.getByRole("tab", { name: "Profile" }).click();
  await expect.element(fold).toHaveAttribute("aria-expanded", "true");

  const pause = screen.getByRole("switch", { name: "Pause bot" });
  const resume = screen.getByRole("switch", { name: "Resume bot" });
  await expect.element(pause).toBeChecked();
  await expect
    .element(screen.getByRole("button", { name: "Open work thread" }))
    .not.toBeInTheDocument();
  await pause.click();
  await expect.element(resume).not.toBeChecked();
  await expect.element(screen.getByRole("button", { name: "Resume" })).toBeVisible();
  expect(forkRequest).toHaveBeenCalledWith(environmentId, "/bots/pause", {
    method: "POST",
    body: { botId, paused: true },
  });

  await resume.click();
  await expect.element(pause).toBeChecked();
  expect(forkRequest).toHaveBeenCalledWith(environmentId, "/bots/pause", {
    method: "POST",
    body: { botId, paused: false },
  });

  const left = screen.getByText("Name", { exact: true }).element().getBoundingClientRect().left;
  const role = screen.getByText("Give this bot instructions in chat.");
  const title = screen.getByText("Settings", { exact: true });
  const permission = screen.getByText("Permission mode", { exact: true });
  for (const text of [role, title, permission]) {
    expect(text.element().getBoundingClientRect().left).toBeCloseTo(left, 0);
  }
  const mode = screen.getByLabelText("Permission mode", { exact: true });
  expect(mode.element().getBoundingClientRect().left).toBeGreaterThan(
    permission.element().getBoundingClientRect().right,
  );
  expect(mode.element().getBoundingClientRect().right).toBeCloseTo(
    pause.element().getBoundingClientRect().right,
    0,
  );

  const increase = screen.getByRole("button", { name: "More turns a day" });
  await increase.click();
  await expect.element(increase).toBeEnabled();
  await expect.element(screen.getByLabelText("turns a day", { exact: true })).toHaveValue("11");
  expect(forkRequest).toHaveBeenCalledWith(environmentId, "/bots/settings", {
    method: "POST",
    body: {
      botId,
      settings: { turnsPerDay: 11, runtimeMode: "auto", threadModel: null, memoryModel: null },
    },
  });

  await increase.click();
  await expect
    .element(screen.getByRole("alert"))
    .toHaveTextContent("Could not save the turn limit.");
  await expect.element(screen.getByLabelText("turns a day", { exact: true })).toHaveValue("11");
});

it("renames in Settings on Enter or blur and discards cancelled or blank names", async () => {
  const botId = "profile-rename";
  setup(botId);
  let name = "Original name";
  vi.mocked(forkRequest).mockImplementation(async (_environment, path, options) => {
    const body = options?.body;
    if (path === "/bots/settings") {
      name = (body as { name: string }).name;
      return {};
    }
    const detail = botDetail(botId, []);
    return { ...detail, bot: { ...detail.bot, name } };
  });
  await page.viewport(1440, 900);
  await using screen = await render(
    <div className="relative flex h-dvh">
      <BotChat environmentId={environmentId} botId={botId} />
    </div>,
  );
  await screen.getByRole("button", { name, exact: true }).click();
  await screen.getByRole("button", { name: "Settings", exact: true }).click();
  const input = screen.getByRole("textbox", { name: "Bot name" });
  await input.fill("Cancelled name");
  await userEvent.keyboard("{Escape}");
  await expect.element(input).toHaveValue("Original name");

  await input.fill("   ");
  await userEvent.keyboard("{Enter}");
  await expect.element(input).toHaveValue("Original name");
  expect(forkRequest).not.toHaveBeenCalledWith(environmentId, "/bots/settings", expect.anything());

  await input.fill("  New name  ");
  await userEvent.keyboard("{Enter}");
  await expect.element(screen.getByRole("button", { name: "New name", exact: true })).toBeVisible();
  expect(forkRequest).toHaveBeenCalledWith(environmentId, "/bots/settings", {
    method: "POST",
    body: {
      botId,
      name: "New name",
      settings: { turnsPerDay: 10, runtimeMode: "auto", threadModel: null, memoryModel: null },
    },
  });

  await input.fill("Saved on blur");
  await userEvent.keyboard("{Tab}");
  await expect
    .element(screen.getByRole("button", { name: "Saved on blur", exact: true }))
    .toBeVisible();
});

it("requires confirmation before deleting the bot from Settings", async () => {
  const botId = "delete-from-settings";
  setup(botId);
  await page.viewport(1440, 900);
  await using screen = await render(
    <div className="relative flex h-dvh">
      <BotChat environmentId={environmentId} botId={botId} />
    </div>,
  );
  await screen.getByRole("button", { name: botId, exact: true }).click();
  await screen.getByRole("button", { name: "Settings", exact: true }).click();
  const remove = screen.getByRole("button", { name: "Delete bot", exact: true });
  const confirmation = page.getByRole("dialog", { name: `Delete ${botId}?` });
  await remove.click();
  await expect.element(confirmation).toBeVisible();
  await confirmation.getByRole("button", { name: "Cancel" }).click();
  await expect.element(confirmation).not.toBeInTheDocument();
  expect(forkRequest).not.toHaveBeenCalledWith(environmentId, "/bots/delete", expect.anything());

  await remove.click();
  await confirmation.getByRole("button", { name: "Delete", exact: true }).click();
  await expect.element(confirmation).not.toBeInTheDocument();
  expect(forkRequest).toHaveBeenCalledWith(environmentId, "/bots/delete", {
    method: "POST",
    body: { botId },
  });
});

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

it("unifies failed attachment sends with inline Not sent · Retry recovery", async () => {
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
  await expect.element(screen.getByText("Not sent", { exact: true })).toBeVisible();
  await screen.getByRole("button", { name: "Retry", exact: true }).click();
  await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(2));
  const requests = vi.mocked(forkRequest).mock.calls.filter(([, path]) => path === "/bots/send");
  expect(requests.at(-1)?.[2]?.body).toEqual({
    botId,
    text: "Read this",
    attachments: [uploadedFile],
  });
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

it("uses a scoped widget document and sends only with confirmation while preserving the draft", async () => {
  const botId = "interactive-bot";
  const widgetId = "test/widget";
  const { messages, send } = setup(botId);
  send.mockResolvedValue({ messageId: "sent-from-widget" });
  messages.push({
    id: "interactive-report",
    role: "bot",
    text: "",
    renders: [
      {
        attachmentId: "widget-test",
        title: "Interactive chart",
        height: 480,
        widgetId,
        sandboxVersion: 2,
      },
    ],
    createdAt,
    turnRunId: null,
  });
  const original = vi.mocked(forkRequest).getMockImplementation()!;
  vi.mocked(forkRequest).mockImplementation(async (environment, path, options) => {
    if (path === "/ui/widgets/test%2Fwidget/document-token") return { token: "scoped+token" };
    return original(environment, path, options);
  });
  await page.viewport(1440, 900);
  await using screen = await render(
    <div className="relative flex h-dvh">
      <BotChat environmentId={environmentId} botId={botId} />
    </div>,
  );
  const preview = screen.getByTitle("Interactive chart");
  await expect.element(preview).toBeVisible();
  const frame = preview.element() as HTMLIFrameElement;
  const openInPanelButton = screen.getByRole("button", { name: "Open in panel", exact: true });
  const fullscreenButton = screen.getByRole("button", { name: "Open full screen", exact: true });
  await expect.element(openInPanelButton).toBeVisible();
  await expect.element(fullscreenButton).toBeVisible();
  const frameRect = frame.getBoundingClientRect();
  const openInPanelRect = openInPanelButton.element().getBoundingClientRect();
  const fullscreenRect = fullscreenButton.element().getBoundingClientRect();
  expect(openInPanelRect.width).toBeGreaterThan(0);
  expect(openInPanelRect.height).toBeGreaterThan(0);
  expect(fullscreenRect.width).toBeGreaterThan(0);
  expect(fullscreenRect.height).toBeGreaterThan(0);
  expect(openInPanelRect.bottom).toBeLessThanOrEqual(frameRect.top);
  expect(fullscreenRect.bottom).toBeLessThanOrEqual(frameRect.top);
  expect(Math.abs(openInPanelRect.top - fullscreenRect.top)).toBeLessThanOrEqual(1);
  expect(Math.abs(openInPanelRect.height - fullscreenRect.height)).toBeLessThanOrEqual(1);
  const url = new URL(frame.src);
  expect(url.searchParams.get("t3ui-doc-token")).toBe("scoped+token");
  expect(url.searchParams.has("wsTicket")).toBe(false);
  expect(forkRequest).toHaveBeenCalledWith(
    environmentId,
    "/ui/widgets/test%2Fwidget/document-token",
    {
      method: "POST",
      signal: expect.any(AbortSignal),
    },
  );

  const draft = botComposerDraftId(environmentId, botId);
  const readDraft = () => useComposerDraftStore.getState().getComposerDraft(draft)?.prompt;
  const emit = (method: string, id: number, text: string) =>
    window.dispatchEvent(
      new MessageEvent("message", {
        source: frame.contentWindow,
        data: { jsonrpc: "2.0", id, method, params: { widgetId, text } },
      }),
    );
  using activation = vi.spyOn(navigator, "userActivation", "get");
  activation.mockReturnValue({ isActive: false, hasBeenActive: true });
  await act(() => {
    frame.focus();
    emit("t3ui/fill-draft", 1, "Inactive text");
  });
  expect(readDraft() ?? "").toBe("");

  activation.mockReturnValue({ isActive: true, hasBeenActive: true });
  await act(() => emit("t3ui/fill-draft", 2, "  Selected notes  "));
  expect(readDraft()).toBe("Selected notes");
  await act(() => {
    frame.focus();
    emit("t3ui/send-message", 3, "Send this exact message");
  });
  const dialog = page.getByRole("alertdialog", { name: `Send message to ${botId}?` });
  await expect.element(dialog.getByText("Send this exact message")).toBeVisible();
  await dialog.getByRole("button", { name: "Cancel" }).click();
  expect(send).not.toHaveBeenCalled();

  await act(() => {
    frame.focus();
    emit("t3ui/send-message", 4, "  Send this exact message  ");
  });
  await dialog.getByRole("button", { name: "Send" }).click();
  expect(send).toHaveBeenCalledTimes(1);
  expect(forkRequest).toHaveBeenCalledWith(environmentId, "/bots/send", {
    method: "POST",
    body: { botId, text: "Send this exact message" },
  });
  expect(readDraft()).toBe("Selected notes");
  expect(preview.element()).toBe(frame);
  expect(frame.src).toBe(url.href);

  await openInPanelButton.click();
  const panel = screen.getByRole("complementary");
  await expect.element(panel.getByTitle("Interactive chart")).toBeVisible();
  const panelFullscreen = panel.getByRole("button", { name: "Open full screen", exact: true });
  await expect.element(panelFullscreen).toBeVisible();
  expect(panelFullscreen.element().closest("header")).not.toBeNull();
  expect(
    panel.element().querySelector('.html-preview-lane button[aria-label="Open full screen"]'),
  ).toBeNull();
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

it("puts stream card metadata in the footer and keeps Resume in the composer banner", async () => {
  await page.viewport(1440, 900);
  const botId = "cards-bot";
  using _renderUrl = vi.spyOn(longLivedAssetUrls, "useLongLivedAssetUrl").mockReturnValue({
    _tag: "Success",
    url: "data:text/html,%3Cp%3EBuild%20details%3C%2Fp%3E",
    expiresAt: Number.MAX_SAFE_INTEGER,
  });
  const base = botDetail(botId, []);
  const failureEnd = "2026-11-28T10:01:00Z";
  const { messages } = setup(botId, {
    bot: { ...base.bot, workThreadId: "cards-work", paused: true },
    questions: [
      {
        id: 1,
        text: "send an update\n\nThe builds are green.",
        createdAt,
        expiresAt: "2026-11-29T10:00:00Z",
        canSettle: true,
      },
    ],
  });
  messages.push(
    {
      id: "routine",
      role: "event",
      text: 'Routine "Check builds" run by hand',
      createdAt,
      turnRunId: null,
    },
    {
      id: "report",
      role: "bot",
      text: "**All builds passed.**",
      renders: [{ attachmentId: "build-report", title: "Build report", height: 480 }],
      createdAt,
      turnRunId: null,
    },
    {
      id: "failure",
      role: "error",
      text: "Could not start the turn.",
      createdAt,
      turnRunId: null,
    },
    {
      id: "failure-repeat",
      role: "error",
      text: "Could not start the turn.",
      createdAt: failureEnd,
      turnRunId: null,
    },
    {
      id: "html-routine",
      role: "event",
      text: 'Routine "Publish chart" triggered',
      createdAt,
      turnRunId: "chart-run",
      event: { kind: "routine" },
    },
    {
      id: "html-report",
      role: "bot",
      text: "",
      renders: [{ attachmentId: "chart-report", title: "Daily chart", height: 480 }],
      createdAt,
      turnRunId: "chart-run",
      routineMessageId: "html-routine",
    },
    {
      id: "quiet-routine",
      role: "event",
      text: 'Routine "Check deploys" triggered',
      createdAt,
      turnRunId: null,
    },
    {
      id: "quiet-marker",
      role: "event",
      text: "Nothing new to report",
      createdAt,
      turnRunId: null,
    },
    {
      id: "event",
      role: "event",
      text: "Connected to builds",
      createdAt,
      turnRunId: null,
    },
  );
  await using screen = await render(<BotChat environmentId={environmentId} botId={botId} />);
  const routine = screen.getByRole("article", { name: "Check builds" });
  const report = routine.getByText("All builds passed.");
  await expect.element(report).toBeVisible();
  const reportPreview = routine.element().querySelector(".html-preview-lane");
  expect(reportPreview).not.toBeNull();
  expect(report.element().getBoundingClientRect().bottom).toBeLessThanOrEqual(
    reportPreview!.getBoundingClientRect().top,
  );
  await expect.element(routine.getByRole("button", { name: "Show more" })).toBeVisible();
  expect(report.element().closest('[data-assistant-citation-source="report"]')).not.toBeNull();
  await expect.element(routine.getByRole("button", { name: "Copy report" })).toBeVisible();
  await expect.element(routine.getByRole("button", { name: "Open thread" })).toBeVisible();
  expect(routine.element().firstElementChild?.textContent).toBe("Check builds");
  expect(routine.element().lastElementChild?.textContent).toMatch(/^.+ · By hand$/);

  const htmlRoutine = screen.getByRole("article", { name: "Publish chart" });
  await expect.element(htmlRoutine.getByRole("button", { name: "Open thread" })).toBeVisible();
  const chartFrame = htmlRoutine
    .element()
    .querySelector<HTMLIFrameElement>('iframe[title="Daily chart"]')!;
  expect(chartFrame).toBeVisible();
  const chartLane = chartFrame.closest(".html-preview-lane")!;
  expect(chartLane.querySelector('button[aria-label="Open in panel"]')).toBeNull();
  const chartFullscreenButton = chartLane.querySelector<HTMLButtonElement>(
    'button[aria-label="Open full screen"]',
  )!;
  await expect.element(chartFullscreenButton).toBeVisible();
  const chartFrameRect = chartFrame.getBoundingClientRect();
  const chartFullscreenRect = chartFullscreenButton.getBoundingClientRect();
  expect(chartFullscreenRect.width).toBeGreaterThan(0);
  expect(chartFullscreenRect.height).toBeGreaterThan(0);
  expect(chartFullscreenRect.bottom).toBeLessThanOrEqual(chartFrameRect.top);
  await expect
    .element(htmlRoutine.getByRole("button", { name: "Copy report" }))
    .not.toBeInTheDocument();
  await expect
    .element(htmlRoutine.getByRole("button", { name: "Open in panel", exact: true }))
    .toBeVisible();

  const quiet = screen.getByRole("article", { name: "Check deploys" });
  await expect.element(quiet).toBeVisible();
  expect(Array.from(quiet.element().children, (slot) => slot.localName)).toEqual([
    "header",
    "footer",
  ]);
  expect(quiet.element().firstElementChild?.textContent).toBe("Check deploys");
  expect(quiet.element().lastElementChild?.textContent).toMatch(/^.+ · Nothing new$/);

  const failure = screen.getByRole("article", {
    name: "Could not start the turn. ×2",
    exact: true,
  });
  await expect
    .element(failure.getByRole("button", { name: "Copy report" }))
    .not.toBeInTheDocument();
  const failureFooter = failure.element().querySelector(":scope > footer");
  expect(failureFooter?.textContent).toBe(
    `${formatDayAwareTimestamp(createdAt, "24-hour")}–${formatShortTimestamp(failureEnd, "24-hour")}`,
  );
  await expect.element(failure.getByRole("button", { name: "Open thread" })).toBeVisible();

  const event = screen.getByRole("article", { name: "Connected to builds" });
  await expect.element(event).toBeVisible();
  expect(event.element().firstElementChild?.textContent).toBe("Connected to builds");
  expect(event.element().querySelector(":scope > footer")?.textContent).toBeTruthy();

  const approval = screen.getByRole("article", { name: "Needs you" });
  expect(approval.element().hasAttribute("data-bot-approval-dock")).toBe(true);
  await expect.element(approval.getByText("The builds are green.")).toBeVisible();
  expect(approval.element().firstElementChild?.textContent).toContain("Needs you");
  await expect.element(approval.getByRole("button", { name: "Inspect" })).toBeVisible();
  const approvalFooter = approval.element().querySelector(":scope > footer");
  expect(approvalFooter?.textContent).toMatch(/^Lapses /);
  expect(approval.getByRole("button", { name: "Decline" }).element().closest("footer")).toBe(
    approvalFooter,
  );
  expect(
    approval.getByRole("button", { name: "Approve", exact: true }).element().closest("footer"),
  ).toBe(approvalFooter);

  await approval.getByRole("button", { name: "Approve and settle" }).click();
  expect(forkRequest).toHaveBeenCalledWith(environmentId, "/bots/question/answer", {
    method: "POST",
    body: { botId, questionId: 1, approve: true, settle: true },
  });

  const paused = screen.getByRole("article", { name: /^Paused\./ });
  await paused.getByRole("button", { name: "Resume" }).click();
  expect(forkRequest).toHaveBeenCalledWith(environmentId, "/bots/pause", {
    method: "POST",
    body: { botId, paused: false },
  });

  await routine.getByRole("button", { name: "Open in panel", exact: true }).first().click();
  await expect.element(page.getByText("All builds passed.", { exact: true }).last()).toBeVisible();
  const previews = document.querySelectorAll<HTMLIFrameElement>('iframe[title="Build report"]');
  expect(previews).toHaveLength(2);
  const panelFrame = previews[1]!;
  await act(() => {
    panelFrame.focus();
    window.dispatchEvent(
      new MessageEvent("message", {
        source: panelFrame.contentWindow,
        data: {
          jsonrpc: "2.0",
          method: "t3/notifications/selection",
          params: { text: "A selected report excerpt", left: 12, top: 20, bottom: 36 },
        },
      }),
    );
  });
  await page.getByRole("button", { name: "Cite selection in composer" }).click();
  const prompt =
    useComposerDraftStore.getState().getComposerDraft(botComposerDraftId(environmentId, botId))
      ?.prompt ?? "";
  expect(collectAssistantCitations(prompt).map(({ citation }) => citation)).toMatchObject([
    { text: "A selected report excerpt", threadId: botId, messageId: "report" },
  ]);

  await htmlRoutine.getByRole("button", { name: "Open in panel", exact: true }).first().click();
  expect(document.querySelectorAll('iframe[title="Daily chart"]')).toHaveLength(2);
});

it("renders Handoff with an Inbox message link and Sent with the confirmed outgoing text", async () => {
  const botId = "inbox-cards";
  const { messages } = setup(botId);
  const source = { channelId: "lark", conversationId: "group", messageId: "source-message" };
  messages.push(
    {
      id: "handoff",
      role: "event",
      text: "Question from Ada",
      createdAt,
      turnRunId: null,
      event: {
        kind: "handoff",
        ...source,
        channelName: "Lark",
        conversationName: "Builds",
        instructions: "Check both builds.",
      },
    },
    {
      id: "sent",
      role: "event",
      text: "The second build is ready.",
      createdAt,
      turnRunId: null,
      event: { kind: "sent", ...source, channelName: "Lark", messageId: "outgoing-message" },
    },
  );
  await using screen = await render(<BotChat environmentId={environmentId} botId={botId} />);
  const handoff = screen.getByRole("article", { name: "Handoff" });
  await expect.element(handoff.getByText(/^.+ · Lark · Builds$/)).toBeVisible();
  await expect.element(handoff.getByText("Question from Ada")).toBeVisible();
  await expect.element(handoff.getByText("Check both builds.")).toBeVisible();
  await expect
    .element(handoff.getByRole("link", { name: "Open original message" }))
    .toHaveAttribute("href", expect.stringContaining("messageId=source-message"));
  expect(handoff.element().firstElementChild?.textContent).toBe("Handoff");
  expect(handoff.element().querySelector(":scope > footer")?.textContent).toMatch(
    /^.+ · Lark · Builds$/,
  );
  const receipt = screen.getByRole("article", { name: "Sent" });
  await expect.element(receipt.getByText("The second build is ready.")).toBeVisible();
  expect(receipt.element().firstElementChild?.textContent).toBe("Sent");
  expect(receipt.element().querySelector('[data-slot="badge"]')).toBeNull();
  const receiptFooter = receipt.element().querySelector(":scope > footer");
  const receiptTime = receiptFooter?.querySelector("time");
  expect(receiptTime?.dateTime).toBe(createdAt);
  expect(receiptFooter?.textContent).toBe(`${receiptTime?.textContent} · Lark`);
});

it("pushes threads onto the unified Back stack and opens the work thread from Profile", async () => {
  const botId = "panel-bot";
  const first = ThreadId.make("work-one");
  const second = ThreadId.make("work-two");
  const base = botDetail(botId, []);
  const { messages } = setup(botId, {
    bot: { ...base.bot, workThreadId: first },
  });
  messages.push(
    { id: "failure-1", role: "error", text: "The turn ended: failed.", createdAt, turnRunId: null },
    { id: "failure-2", role: "error", text: "The turn ended: failed.", createdAt, turnRunId: null },
    {
      id: "bot-reply",
      role: "bot",
      text: formatThreadLink({ environmentId, threadId: second }, "Second work"),
      createdAt,
      turnRunId: null,
    },
  );
  const useShell = vi.mocked(useThreadShell);
  using _shell = {
    [Symbol.dispose]: () => {
      useShell.mockReset();
    },
  };
  useShell.mockImplementation((ref) =>
    ref?.environmentId === environmentId && (ref.threadId === first || ref.threadId === second)
      ? makeThreadFixture({
          id: ref.threadId,
          environmentId,
          title: ref.threadId === first ? "First work" : "Second work",
          modelSelection: base.bot.modelSelection,
          runtime: null,
        })
      : null,
  );
  await page.viewport(1440, 900);
  await using screen = await render(
    <div className="relative flex h-dvh">
      <BotChat environmentId={environmentId} botId={botId} />
    </div>,
  );
  const title = screen.getByRole("button", { name: botId, exact: true });
  await expect.element(screen.getByText("Turn failed ×2")).toBeVisible();
  await screen.getByRole("button", { name: "Open thread" }).click();
  await expect.element(screen.getByText("Embedded work-one")).toBeVisible();
  const secondLink = screen.getByRole("button", { name: "Thread, Second work" });
  await expect.element(secondLink).toHaveAttribute("aria-description", "Ready");
  await secondLink.click();
  await expect.element(screen.getByText("Embedded work-two")).toBeVisible();
  await expect.element(screen.getByText("Embedded work-one")).not.toBeInTheDocument();
  await expect.element(screen.getByRole("button", { name: "Open full thread" })).toBeVisible();

  // Back pops to First work, Escape pops to root switcher.
  await screen.getByRole("button", { name: "Back", exact: true }).click();
  await expect.element(screen.getByText("Embedded work-one")).toBeVisible();
  await userEvent.keyboard("{Escape}");
  await expect.element(screen.getByRole("tablist", { name: "Workspace" })).toBeVisible();

  await title.click();
  await expect.element(title).toHaveAttribute("aria-expanded", "true");
  const workThread = screen.getByRole("button", { name: "Open work thread" });
  await workThread.click();
  await expect.element(screen.getByText("Embedded work-one")).toBeVisible();
  const openFullThread = screen.getByRole("button", { name: "Open full thread" });
  const toggle = screen.getByRole("button", { name: "Toggle right panel" });
  expect(openFullThread.element().getBoundingClientRect().right).toBeLessThan(
    toggle.element().getBoundingClientRect().left,
  );
  await openFullThread.click();
  await vi.waitFor(() =>
    expect(screen.router?.state.location.pathname).toBe(`/${environmentId}/${first}`),
  );
});

it("opens the Profile work thread in the main view with a modifier", async () => {
  const botId = "work-thread-modifier";
  const workThreadId = ThreadId.make("modified-work");
  setup(botId, { bot: { ...botDetail(botId, []).bot, workThreadId } });
  await page.viewport(1024, 768);
  await using screen = await render(
    <div className="relative flex h-dvh">
      <BotChat environmentId={environmentId} botId={botId} />
    </div>,
  );
  await screen.getByRole("button", { name: botId, exact: true }).click();
  await screen.getByRole("button", { name: "Open work thread" }).click({
    modifiers: ["ControlOrMeta"],
  });
  await vi.waitFor(() =>
    expect(screen.router?.state.location.pathname).toBe(`/${environmentId}/${workThreadId}`),
  );
});

it("keeps each bot's Workspace tabs, selection and Done across bot switches", async () => {
  const botA = "switch-a";
  const botB = "switch-b";
  const work = ThreadId.make("switch-work");
  const base = botDetail(botA, []);
  const reply = {
    id: "switch-reply",
    role: "bot",
    text: formatThreadLink({ environmentId, threadId: work }, "Switch work"),
    createdAt,
    turnRunId: null,
  } satisfies BotChatMessage;
  vi.mocked(forkRequest)
    .mockReset()
    .mockImplementation(async (_environment, path) => {
      const id = path.includes(botA) ? botA : botB;
      return {
        ...botDetail(id, id === botA ? [reply] : []),
        items: [
          {
            id: 1,
            status: "done",
            setAside: false,
            title: "Shipped",
            note: "",
            updatedAt: createdAt,
          },
        ],
      };
    });
  const useShell = vi.mocked(useThreadShell);
  using _shell = { [Symbol.dispose]: () => void useShell.mockReset() };
  useShell.mockImplementation((ref) =>
    ref?.threadId === work
      ? makeThreadFixture({
          id: work,
          environmentId,
          title: "Switch work",
          modelSelection: base.bot.modelSelection,
          runtime: null,
        })
      : null,
  );
  await page.viewport(1440, 900);
  const chat = (id: string) => (
    <div className="relative flex h-dvh">
      <BotChat key={id} environmentId={environmentId} botId={id} />
    </div>
  );
  await using screen = await render(chat(botA));
  await screen.getByRole("button", { name: "Thread, Switch work" }).click();
  await expect.element(screen.getByText("Embedded switch-work")).toBeVisible();

  await screen.rerender(chat(botB));
  await expect.element(screen.getByRole("button", { name: botB, exact: true })).toBeVisible();
  await expect.element(screen.getByText("Embedded switch-work")).not.toBeInTheDocument();
  await screen.getByRole("tab", { name: "Work" }).click();
  await screen.getByRole("button", { name: /Done/ }).click();
  await expect.element(screen.getByText("Shipped")).toBeVisible();

  await screen.rerender(chat(botA));
  await expect.element(screen.getByText("Embedded switch-work")).toBeVisible();
  await screen.getByRole("button", { name: "Back", exact: true }).click();
  await expect.element(screen.getByText("Shipped")).not.toBeInTheDocument();

  await screen.rerender(chat(botB));
  await expect
    .element(screen.getByRole("tab", { name: "Work" }))
    .toHaveAttribute("aria-selected", "true");
  await expect.element(screen.getByText("Shipped")).toBeVisible();
});

it("falls back to Work when a remembered thread detail's thread was deleted", async () => {
  const botId = "deleted-thread-bot";
  setup(botId);
  useBotWorkspaceStore.getState().update(botWorkspaceKey(environmentId, botId), {
    page: "profile",
    stack: [
      { kind: "thread", target: scopeThreadRef(environmentId, ThreadId.make("deleted-work")) },
    ],
  });
  const status = vi.mocked(useEnvironmentShellStatus);
  using _status = { [Symbol.dispose]: () => void status.mockReset() };
  status.mockReturnValue("live");
  await page.viewport(1440, 900);
  await using screen = await render(
    <div className="relative flex h-dvh">
      <BotChat environmentId={environmentId} botId={botId} />
    </div>,
  );
  await expect
    .element(screen.getByRole("tab", { name: "Work" }))
    .toHaveAttribute("aria-selected", "true");
  await expect.element(screen.getByRole("tab", { name: "Thread" })).not.toBeInTheDocument();
  await expect.element(screen.getByText("This thread is unavailable.")).not.toBeInTheDocument();
});

it("collapses a user quote until its disclosure is clicked", async () => {
  const botId = "quote-bot";
  const { messages } = setup(botId);
  messages.push({
    id: "quoted-message",
    role: "user",
    text: "Read this.\n\n> First quoted paragraph\n>\n> A second paragraph",
    createdAt,
    turnRunId: "turn",
  });
  await using screen = await render(<BotChat environmentId={environmentId} botId={botId} />);
  const quote = screen.getByRole("button", { name: /First quoted paragraph/ });
  await expect.element(quote).toHaveAttribute("aria-expanded", "false");
  await expect
    .element(screen.getByText("A second paragraph", { exact: true }))
    .not.toBeInTheDocument();
  await quote.click();
  await expect.element(screen.getByText("A second paragraph", { exact: true })).toBeVisible();
});

it("updates an item's status when its thread shell clears an approval", async () => {
  const botId = "live-item-bot";
  const threadId = ThreadId.make("live-item-worker");
  const thread = makeThreadFixture({
    id: threadId,
    environmentId,
    runtime: null,
    hasPendingApprovals: true,
  });
  const shell = Atom.make(thread);
  const registry = AtomRegistry.make();
  const readShell = environmentThreadShells.quietThreadShellAtom;
  using _shell = vi
    .spyOn(environmentThreadShells, "quietThreadShellAtom")
    .mockImplementation((ref) =>
      ref.environmentId === environmentId && ref.threadId === threadId ? shell : readShell(ref),
    );
  setup(botId, {
    items: [
      {
        id: 1,
        title: "Review release",
        status: "waiting",
        note: "Check the result",
        updatedAt: createdAt,
        setAside: false,
      },
    ],
    threads: [
      {
        threadId,
        itemId: 1,
        status: "completed",
        takenOver: false,
        title: "Release worker",
        createdAt,
        follow: "now",
      },
    ],
    routines: [],
    memory: {
      path: "/workspace/memory",
      fileCount: 0,
      updatedAt: null,
      threadId: null,
      lastRun: null,
    },
  });
  await page.viewport(1440, 900);
  await using screen = await render(
    <RegistryContext.Provider value={registry}>
      <div className="relative flex h-dvh">
        <BotChat environmentId={environmentId} botId={botId} />
      </div>
    </RegistryContext.Provider>,
  );
  const title = screen.getByRole("button", { name: botId, exact: true });
  await expect.element(title).toBeVisible();
  if (!document.querySelector("aside")) await title.click();
  await screen.getByRole("tab", { name: "Work" }).click();
  const worker = screen.getByRole("button", { name: "Release worker" });
  await expect.element(worker).toHaveAttribute("aria-description", "Approval");
  await expect
    .element(screen.getByRole("heading", { name: "Needs you", exact: true }))
    .toBeVisible();
  await expect.element(screen.getByText("Next: Check the result")).toBeVisible();

  await act(() => registry.set(shell, { ...thread, hasPendingApprovals: false }));

  await expect.element(worker).toHaveAttribute("aria-description", "Done");
  await expect.element(screen.getByRole("heading", { name: "Ready", exact: true })).toBeVisible();
  await expect.element(screen.getByText("Waiting on others", { exact: true })).toBeVisible();
  await expect
    .element(screen.getByRole("heading", { name: "Needs you", exact: true }))
    .not.toBeInTheDocument();
});

it("folds Done and keeps it open with item and loose thread cards at one panel width", async () => {
  const botId = "done-bot";
  const settledThreadId = ThreadId.make("loose-thread");
  setup(botId, {
    items: [
      {
        id: 1,
        status: "done",
        setAside: false,
        title: "Ship it",
        note: "Released to customers.",
        updatedAt: createdAt,
      },
    ],
    threads: [
      {
        threadId: "done-thread",
        itemId: 1,
        status: "completed",
        takenOver: false,
        title: "Shipping work",
        createdAt,
        follow: "now",
      },
      {
        threadId: settledThreadId,
        itemId: null,
        status: "running",
        takenOver: true,
        settled: true,
        title: "Loose work",
        createdAt,
        follow: "now",
      },
    ],
  });
  const useShell = vi.mocked(useThreadShell);
  const readThread = useShell.getMockImplementation();
  const settledShell = makeThreadFixture({
    id: settledThreadId,
    environmentId,
    title: "Loose work",
    settledOverride: "settled",
  });
  using _shell = {
    [Symbol.dispose]: () => {
      if (readThread) useShell.mockImplementation(readThread);
      else useShell.mockReset();
    },
  };
  useShell.mockImplementation((ref) => {
    const existing = readThread?.(ref) ?? null;
    return ref?.threadId === settledThreadId ? settledShell : existing;
  });
  await page.viewport(1440, 900);
  await using screen = await render(
    <div className="relative flex h-dvh">
      <BotChat environmentId={environmentId} botId={botId} />
    </div>,
  );
  await expect.element(screen.getByRole("button", { name: botId, exact: true })).toBeVisible();
  if (!document.querySelector("aside")) {
    await screen.getByRole("button", { name: botId, exact: true }).click();
  }
  const panel = () => document.querySelector("aside")!.getBoundingClientRect().width;
  await screen.getByRole("tab", { name: "Work" }).click();
  const width = panel();
  const doneTitle = screen.getByRole("button", { name: /Done/ });
  await expect.element(doneTitle).toHaveTextContent("Done2");
  await expect.element(doneTitle).toHaveAttribute("aria-expanded", "false");
  await expect.element(screen.getByText("Loose work")).not.toBeInTheDocument();
  await doneTitle.click();
  await expect.element(doneTitle).toHaveAttribute("aria-expanded", "true");
  await expect.element(screen.getByText("Released to customers.")).toBeVisible();
  await expect.element(screen.getByText("Shipping work")).toBeVisible();
  const settledThread = screen.getByRole("button", { name: "Loose work", exact: true });
  await expect.element(settledThread).toBeVisible();
  await expect.element(settledThread).toHaveAttribute("aria-description", "Finished");
  await expect.element(screen.getByRole("button", { name: "Hand back" })).not.toBeInTheDocument();
  await expect.element(screen.getByRole("heading", { name: "Active", exact: true })).toBeVisible();
  await expect.element(screen.getByText("Nothing active.")).toBeVisible();

  await screen.getByRole("tab", { name: "Profile" }).click();
  expect(panel()).toBe(width);
  await screen.getByRole("tab", { name: "Work" }).click();
  await expect.element(screen.getByText("Shipping work")).toBeVisible();

  await screen.getByText("Shipping work").click();
  await expect.element(screen.getByText("This thread is unavailable.")).toBeVisible();
  expect(panel()).toBe(width);
  await screen.getByRole("button", { name: "Back", exact: true }).click();
  await expect.element(screen.getByText("Shipping work")).toBeVisible();
  await settledThread.click();
  await expect.element(screen.getByText("Embedded loose-thread")).toBeVisible();
});

it("opens the memory index and follows an entry link inside the right-panel detail stack", async () => {
  const botId = "memory-bot";
  setup(botId, {
    memory: {
      path: "/workspace/memory",
      fileCount: 2,
      updatedAt: "2026-11-20T10:00:00Z",
      threadId: null,
      lastRun: null,
    },
  });
  const request = vi.mocked(forkRequest).getMockImplementation()!;
  vi.mocked(forkRequest).mockImplementation(async (environment, path, options) => {
    if (path === `/bots/file?botId=${botId}&kind=memory&name=MEMORY.md`) {
      return { name: "MEMORY.md", text: "# Memory\n\n- [Release setup](release.md) — CI facts" };
    }
    if (path === `/bots/file?botId=${botId}&kind=memory&name=release.md`) {
      return {
        name: "release.md",
        text: "---\nname: Release setup\ndescription: CI facts\nmetadata:\n  type: project\n---\nBuilds run on Node 26.",
      };
    }
    return request(environment, path, options);
  });
  await page.viewport(1440, 900);
  await using screen = await render(
    <div className="relative flex h-dvh">
      <BotChat environmentId={environmentId} botId={botId} />
    </div>,
  );
  await expect.element(screen.getByRole("button", { name: botId, exact: true })).toBeVisible();
  if (!document.querySelector("aside")) {
    await screen.getByRole("button", { name: botId, exact: true }).click();
  }
  await screen.getByRole("tab", { name: "Profile" }).click();
  await screen.getByRole("button", { name: /Memory 2 files · updated/ }).click();
  await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
  await expect.element(screen.getByRole("link", { name: "Release setup" })).toBeVisible();
  await screen.getByRole("link", { name: "Release setup" }).click();
  await expect.element(screen.getByText("Builds run on Node 26.")).toBeVisible();
  await expect.element(screen.getByText("CI facts")).not.toBeInTheDocument();
  // Multi-level Back: release.md → Memory → Profile.
  await screen.getByRole("button", { name: "Back", exact: true }).click();
  await expect.element(screen.getByRole("link", { name: "Release setup" })).toBeVisible();
  await screen.getByRole("button", { name: "Back", exact: true }).click();
  await expect.element(screen.getByRole("tab", { name: "Profile" })).toBeVisible();
});

it("shows Instructions, Connectors and Routines and hides empty Memory", async () => {
  const botId = "profile-bot";
  setup(botId);
  await page.viewport(1440, 900);
  await using screen = await render(
    <div className="relative flex h-dvh">
      <BotChat environmentId={environmentId} botId={botId} />
    </div>,
  );
  await expect.element(screen.getByRole("button", { name: botId, exact: true })).toBeVisible();
  if (!document.querySelector("aside")) {
    await screen.getByRole("button", { name: botId, exact: true }).click();
  }
  await screen.getByRole("tab", { name: "Profile" }).click();
  await expect.element(screen.getByRole("button", { name: "Edit instructions" })).toBeVisible();
  await expect.element(screen.getByRole("button", { name: /^Memory/ })).not.toBeInTheDocument();
  await expect.element(screen.getByText("Ask in chat to connect a service.")).toBeVisible();
  await screen.getByRole("button", { name: "Add connector" }).click();
  await expect
    .element(page.getByRole("menuitem", { name: /Chat channels you add in Settings/ }))
    .toBeVisible();
  await userEvent.keyboard("{Escape}");
  await screen.getByRole("tab", { name: "Work" }).click();
  await expect.element(screen.getByText("Ask in chat to set a routine.")).toBeVisible();
  await expect.element(screen.getByText(/No routines/)).not.toBeInTheDocument();
});

it("steps through approvals, inspects them, expands working trace, cancels waiting, and settles ready items", async () => {
  const botId = "redesign-e2e";
  const base = botDetail(botId, []);
  const { messages } = setup(botId, {
    bot: { ...base.bot, workThreadId: "work-trace" },
    workingSince: createdAt,
    activity: { text: "Checking build logs", threadId: "work-trace" },
    recentActivity: [
      { text: "Fetched open PRs", threadId: "work-trace" },
      { text: "Checking build logs", threadId: "work-trace" },
    ],
    questions: [
      {
        id: 10,
        text: "post release summary\n\nFull first approval details.",
        createdAt,
        expiresAt: "2026-11-29T10:00:00Z",
        canSettle: true,
      },
      {
        id: 11,
        text: "rerun flaky check\n\nFull second approval details.",
        createdAt,
        expiresAt: "2026-11-29T11:00:00Z",
      },
    ],
    items: [
      {
        id: 7,
        title: "Verify nightly build",
        status: "open",
        note: "Ready to close",
        updatedAt: createdAt,
        setAside: false,
      },
    ],
    routines: [
      {
        id: 3,
        title: "Morning check",
        prompt: "Check CI",
        schedule: { type: "daily", time: "09:00" },
        nextDueAt: "2026-11-29T09:00:00Z",
      },
    ],
  });
  messages.push({
    id: "waiting-user",
    role: "user",
    text: "Hold on a second",
    createdAt,
    turnRunId: null,
  });

  await page.viewport(1440, 900);
  await using screen = await render(
    <div className="relative flex h-dvh">
      <BotChat environmentId={environmentId} botId={botId} />
    </div>,
  );

  // Sticky single-card stepper for approvals.
  const dock = screen.getByRole("article", { name: "Needs you" });
  await expect.element(dock.getByText("1 / 2")).toBeVisible();
  await expect.element(dock.getByText("Full first approval details.")).toBeVisible();
  await dock.getByRole("button", { name: "Next approval" }).click();
  await expect.element(dock.getByText("2 / 2")).toBeVisible();
  await expect.element(dock.getByText("Full second approval details.")).toBeVisible();

  // Inspect pushes full approval into the right Workspace Detail Stack.
  await dock.getByRole("button", { name: "Inspect" }).click();
  await expect.element(screen.getByText("Approval details")).toBeVisible();
  await screen.getByRole("button", { name: "Back", exact: true }).click();

  // Inline expandable Working step trace + Stop action in composer.
  const workingToggle = screen.getByRole("button", { name: /Working for/ });
  await expect.element(workingToggle).toHaveAttribute("aria-expanded", "false");
  await workingToggle.click();
  await expect.element(workingToggle).toHaveAttribute("aria-expanded", "true");
  await expect.element(screen.getByText("Fetched open PRs")).toBeVisible();
  await screen.getByRole("button", { name: "Stop", exact: true }).click();
  expect(forkRequest).toHaveBeenCalledWith(environmentId, "/bots/stop", {
    method: "POST",
    body: { botId },
  });

  await expect
    .element(screen.getByRole("button", { name: "Stopping", exact: true }))
    .toBeDisabled();

  // Cancel queued waiting user message.
  await screen.getByRole("button", { name: "Cancel", exact: true }).click();
  expect(forkRequest).toHaveBeenCalledWith(environmentId, "/bots/chat/cancel", {
    method: "POST",
    body: { botId, messageId: "waiting-user" },
  });

  // Ready section exposes Settle, and Routines tucks Delete into the more menu.
  await screen.getByRole("tab", { name: "Work" }).click();
  await expect.element(screen.getByRole("heading", { name: "Ready", exact: true })).toBeVisible();
  await screen.getByRole("button", { name: "Settle", exact: true }).click();
  expect(forkRequest).toHaveBeenCalledWith(environmentId, "/bots/item/done", {
    method: "POST",
    body: { botId, itemId: 7 },
  });
  await screen.getByRole("button", { name: "Actions for Morning check" }).click();
  await expect.element(page.getByRole("menuitem", { name: "Delete routine" })).toBeVisible();
});
