import * as NodeVM from "node:vm";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { createUiWidgetStateStore, type ForkUiWidgetState } from "@t3tools/fork-client/ui";
import { expect, it, vi } from "vite-plus/test";

import { appendBotCitation } from "../bots/botCitation";
import { botDraftKey } from "../bots/botDraftKey";
import { htmlRenderCitation } from "@t3tools/client-runtime/html-render-citation";
import {
  botWidgetDraftSuffix,
  confirmBotWidgetSend,
  createBotWidgetActionController,
} from "./botWidgetActionController";
import { createMobileBotWidgetStore } from "./createMobileBotWidgetStore";
import {
  allowsBotWidgetImage,
  botWidgetPostScript,
  isSameBotWidgetDocument,
  showBotWidgetPreview,
} from "./botWidgetWebViewPolicy";
import { verifyBotAttachment } from "./verifyBotAttachment";

const environmentId = EnvironmentId.make("env");

it("appends to an empty or existing Bot draft and enforces the cooldown", () => {
  const now = vi.spyOn(Date, "now").mockReturnValue(1_000);
  using _clock = { [Symbol.dispose]: () => now.mockRestore() };
  const draft = { text: "", attachments: [{ id: "existing" }] };
  const actions = createBotWidgetActionController({
    isActive: () => true,
    isPosting: () => false,
    sendUnavailable: () => undefined,
    fill: (text) => {
      draft.text += botWidgetDraftSuffix(draft.text, text);
    },
    confirm: async () => false,
    send: async () => undefined,
  });
  expect(actions.fillDraft("  first  ")).toEqual({ ok: true });
  expect(draft.text).toBe("first");
  expect(actions.fillDraft("too soon")).toEqual({ ok: false, reason: "cooldown" });
  now.mockReturnValue(1_500);
  expect(actions.fillDraft("second")).toEqual({ ok: true });
  expect(draft).toEqual({ text: "first\n\nsecond", attachments: [{ id: "existing" }] });
});

it("serializes confirmation across documents, rechecks authorization and only sends confirmed text", async () => {
  let active = true;
  let allowed = true;
  const alert = vi.fn<Parameters<typeof confirmBotWidgetSend>[0]>();
  const send = vi.fn<(text: string) => Promise<void>>();
  const host = {
    isActive: () => active,
    isPosting: () => false,
    sendUnavailable: () => (allowed ? undefined : ("forbidden" as const)),
    fill: vi.fn(),
    confirm: (text: string) => confirmBotWidgetSend(alert, "Release Watcher", text),
    send,
  };
  const actions = createBotWidgetActionController(host);
  const other = createBotWidgetActionController(host);
  const cancelled = actions.sendMessage("cancel me");
  await expect(other.sendMessage("second")).resolves.toEqual({ sent: false, reason: "busy" });
  expect(alert.mock.lastCall?.slice(0, 2)).toEqual(["Send to Release Watcher?", "cancel me"]);
  alert.mock.lastCall?.[2][0]?.onPress();
  await expect(cancelled).resolves.toEqual({ sent: false, reason: "cancelled" });

  const inactive = actions.sendMessage("inactive");
  active = false;
  alert.mock.lastCall?.[2][1]?.onPress();
  await expect(inactive).resolves.toEqual({ sent: false, reason: "inactive" });
  active = true;

  const revoked = other.sendMessage("revoked");
  allowed = false;
  alert.mock.lastCall?.[2][1]?.onPress();
  await expect(revoked).resolves.toEqual({ sent: false, reason: "forbidden" });
  allowed = true;
  expect(send).not.toHaveBeenCalled();

  const sent = other.sendMessage("plain <b>text</b>");
  expect(alert.mock.lastCall?.[1]).toBe("plain <b>text</b>");
  alert.mock.lastCall?.[2][1]?.onPress();
  await expect(sent).resolves.toEqual({ sent: true });
  expect(send).toHaveBeenCalledExactlyOnceWith("plain <b>text</b>");
  expect(host.fill).not.toHaveBeenCalled();
});

it("rejects external image sources and every mixed gallery, and escapes the reply script", () => {
  const data = "data:image/png;base64,AAAA";
  const external = "https://example.com/image";
  const image = (src: string, images: unknown[]) => ({
    jsonrpc: "2.0",
    method: "t3/notifications/open-image",
    params: { src, images },
  });
  expect(allowsBotWidgetImage({ method: "ui/open-link", params: { url: external } })).toBe(false);
  expect(allowsBotWidgetImage(image(external, [{ src: data }]))).toBe(false);
  expect(allowsBotWidgetImage(image(data, [{ src: data }, { src: external }]))).toBe(false);
  expect(allowsBotWidgetImage(image(data, [{ src: data }]))).toBe(true);
  expect(botWidgetPostScript({ text: "<\u2028\u2029" })).toContain("\\u003c\\u2028\\u2029");
});

const state = {
  widgetId: "widget",
  attachmentId: "asset",
  scopeKind: "bot",
  scopeId: "bot",
  sandboxVersion: 2,
  revision: 1,
  hasState: true,
  state: "initial",
  updatedAt: "",
};

it("flushes a widget as its inline guest is evicted and restores it to another guest", async () => {
  let persisted: ForkUiWidgetState = { ...state, scopeKind: "bot" };
  const botWidgetStateStore = createUiWidgetStateStore({
    getState: async () => persisted,
    postState: async (_environmentId, _widgetId, body) => {
      persisted = { ...persisted, state: body.state, revision: persisted.revision + 1 };
      return persisted;
    },
  });
  const postSync = vi.fn();
  const unmount = botWidgetStateStore.mount(environmentId, "widget", {
    hostInstanceId: "inline",
    postSync,
  });
  botWidgetStateStore.handleGuestReady(environmentId, "widget", "inline", 1);
  await botWidgetStateStore.handleReconnect(environmentId);
  botWidgetStateStore.handleGuestStateChange(environmentId, "widget", "inline", "saved");
  unmount();
  await botWidgetStateStore.flush(environmentId, "widget");
  expect(persisted.state).toBe("saved");
  const remount = botWidgetStateStore.mount(environmentId, "widget", {
    hostInstanceId: "fullscreen",
    postSync,
  });
  botWidgetStateStore.handleGuestReady(environmentId, "widget", "fullscreen", 1);
  expect(postSync).toHaveBeenLastCalledWith(
    expect.objectContaining({
      params: expect.objectContaining({ state: "saved", revision: 2 }),
    }),
  );
  remount();
});

it("verifies the Bot message and widget attachment together, and accepts verified legacy renders", async () => {
  const route = {
    attachmentId: "asset",
    forkBotId: "bot",
    forkMessageId: "message",
    forkWidgetId: "widget",
    forkSandboxVersion: "2",
  };
  const signal = new AbortController().signal;
  const chat = (render: object) => ({ chat: [{ id: "message", renders: [render] }] });
  const widget = { attachmentId: "asset", widgetId: "widget", sandboxVersion: 2 };
  const request = vi
    .fn()
    .mockResolvedValueOnce(chat(widget))
    .mockResolvedValueOnce({ bot: { name: "Release Watcher" } })
    .mockResolvedValueOnce(chat(widget))
    .mockResolvedValueOnce({ bot: { name: "Release Watcher" } })
    .mockResolvedValueOnce(chat({ attachmentId: "asset" }));
  const readWidget = vi
    .fn()
    .mockResolvedValueOnce({ ...state, scopeId: "another-bot" })
    .mockResolvedValueOnce(state);
  const transport = { request, readWidget };
  await expect(verifyBotAttachment(environmentId, route, signal, transport)).resolves.toBeNull();
  await expect(verifyBotAttachment(environmentId, route, signal, transport)).resolves.toEqual({
    botId: "bot",
    messageId: "message",
    widgetId: "widget",
    botName: "Release Watcher",
  });
  await expect(
    verifyBotAttachment(
      environmentId,
      {
        attachmentId: "asset",
        forkBotId: "bot",
        forkMessageId: "message",
      },
      signal,
      transport,
    ),
  ).resolves.toEqual({ botId: "bot", messageId: "message" });
});

it("represents the quoted selection as a Bot Markdown citation", () => {
  const citation = htmlRenderCitation(
    { environmentId, threadId: ThreadId.make("bot") },
    "message",
    "selected",
  );
  expect(botDraftKey(environmentId, "bot")).toBe("env:bot-%22bot%22");
  expect(appendBotCitation("Look at this", citation)).toMatch(
    /^Look at this \[Assistant quote\]\(t3-citation:[^)]+\) $/,
  );
});

it("does not accept fill-draft during a regular Bot send", () => {
  let posting = true;
  const fill = vi.fn();
  const actions = createBotWidgetActionController({
    isActive: () => true,
    isPosting: () => posting,
    sendUnavailable: () => undefined,
    fill,
    confirm: async () => false,
    send: async () => undefined,
  });
  expect(actions.fillDraft("new text")).toEqual({ ok: false, reason: "sending" });
  expect(fill).not.toHaveBeenCalled();
  posting = false;
  expect(actions.fillDraft("new text")).toEqual({ ok: true });
  expect(fill).toHaveBeenCalledExactlyOnceWith("new text");
});

it("leaves fullscreen widget rendering when Source is selected", () => {
  expect(showBotWidgetPreview("html")).toBe(true);
  expect(showBotWidgetPreview("source")).toBe(false);
});

it("preserves guest readiness across same-document history notifications", () => {
  const source =
    "https://example.com/api/fork/ui/widgets/widget/document?t3ui-doc-token=token#theme";
  expect(
    isSameBotWidgetDocument(source, "https://example.com/api/fork/ui/widgets/widget/document"),
  ).toBe(true);
  expect(isSameBotWidgetDocument(source, source + "-changed")).toBe(true);
  expect(isSameBotWidgetDocument(source, source.replace("example.com", "other.example"))).toBe(
    false,
  );
  expect(
    isSameBotWidgetDocument(source, source.replace("/widget/document", "/other/document")),
  ).toBe(false);
});

it("round-trips __proto__ as an own JSON property in the injected reply", () => {
  const postMessage = vi.fn();
  const payload: unknown = JSON.parse('{"state":{"__proto__":{"kind":"own"}}}');
  const script = botWidgetPostScript({ payload, text: "<\u2028\u2029" });
  NodeVM.runInNewContext(script, { window: { postMessage } });
  const message = postMessage.mock.lastCall?.[0];
  expect(message).toEqual({ payload, text: "<\u2028\u2029" });
  expect(Object.hasOwn(message.payload.state, "__proto__")).toBe(true);
  expect(script).not.toMatch(/[<\u2028\u2029]/u);
});

it("keeps one environment listener through an offline last unmount and releases it after recovery", async () => {
  let online = false;
  let persisted: ForkUiWidgetState = { ...state, scopeKind: "bot" };
  const unsubscribe = vi.fn();
  const subscribe = vi.fn<Parameters<typeof createMobileBotWidgetStore>[1]>(() => unsubscribe);
  const store = createMobileBotWidgetStore(
    {
      getState: async () => persisted,
      postState: async (_environmentId, _widgetId, body) => {
        if (!online) throw new Error("offline");
        persisted = { ...persisted, state: body.state, revision: persisted.revision + 1 };
        return persisted;
      },
    },
    subscribe,
  );
  const unmountInline = store.mount(environmentId, "widget", {
    hostInstanceId: "inline",
    postSync: vi.fn(),
  });
  const unmountFullscreen = store.mount(environmentId, "widget", {
    hostInstanceId: "fullscreen",
    postSync: vi.fn(),
  });
  expect(subscribe).toHaveBeenCalledOnce();
  store.handleGuestReady(environmentId, "widget", "inline", 1);
  await store.handleReconnect(environmentId);
  store.handleGuestStateChange(environmentId, "widget", "inline", "offline change");
  await unmountInline();
  await unmountFullscreen();
  expect(store.getSnapshot(environmentId, "widget")?.hasPendingWrite).toBe(true);
  expect(unsubscribe).not.toHaveBeenCalled();
  online = true;
  await subscribe.mock.lastCall?.[1]({ type: "reconnect" });
  expect(persisted.state).toBe("offline change");
  expect(unsubscribe).toHaveBeenCalledOnce();
});
