import { describe, expect, it, vi } from "vite-plus/test";

import { cancelBotSend, confirmBotSend } from "./BotSendConfirmDialog";
import {
  allowsWidgetActivation,
  appendWidgetDraft,
  blockedWidgetBridgeMessage,
  isSafeWidgetImage,
  sendWidgetMessage,
  widgetDocumentUrl,
} from "./botHtmlBridge";

describe("Bot HTML sandbox bridge", () => {
  it("builds a scoped document URL without reusable environment credentials", () => {
    const url = new URL(widgetDocumentUrl("https://host.test", "a/b", "a+=&b", true, true));
    expect(url.pathname).toBe("/api/fork/ui/widgets/a%2Fb/document");
    expect([...url.searchParams.entries()]).toEqual([
      ["t3ui-doc-token", "a+=&b"],
      ["t3-selection", "1"],
      ["t3-fullscreen", "1"],
    ]);
  });

  it("preserves an existing draft and appends after a blank line", () => {
    expect(appendWidgetDraft("", "Chart notes")).toBe("Chart notes");
    expect(appendWidgetDraft("Review this citation", "Chart notes")).toBe(
      "Review this citation\n\nChart notes",
    );
  });

  it("requires both frame focus and activation from the requesting iframe", () => {
    const view = {};
    const frame = {} as HTMLIFrameElement;
    for (const [focused, isActive, matching, expected] of [
      [true, true, true, true],
      [false, true, true, false],
      [true, false, true, false],
      [true, true, false, false],
      [true, undefined, true, true],
    ] as const) {
      Object.assign(frame, {
        ownerDocument: {
          activeElement: focused ? frame : null,
          defaultView: {
            navigator: { userActivation: isActive === undefined ? undefined : { isActive } },
          },
        },
        contentWindow: view,
      });
      expect(allowsWidgetActivation(frame, { source: matching ? view : {} } as MessageEvent)).toBe(
        expected,
      );
    }
  });

  it("blocks link requests with a JSON-RPC error", () => {
    expect(
      blockedWidgetBridgeMessage({
        jsonrpc: "2.0",
        id: 4,
        method: "ui/open-link",
        params: { url: "https://host.test" },
      })?.reply,
    ).toEqual({
      jsonrpc: "2.0",
      id: 4,
      error: { code: -32601, message: "Links are disabled." },
    });
  });

  it("requires every image in the original notification to be a typed inline image", () => {
    const src = "data:image/png;base64,AA==";
    expect(isSafeWidgetImage({ src, images: [{ src }] })).toBe(true);
    const imageEvent = { jsonrpc: "2.0", method: "t3/notifications/open-image" };
    expect(blockedWidgetBridgeMessage({ ...imageEvent, params: { src } })).toBeUndefined();
    for (const external of [
      "https://host.test/image",
      "http://host.test/image",
      "data:text/html,x",
      "blob:opaque",
    ]) {
      expect(isSafeWidgetImage({ src: external })).toBe(false);
      expect(
        blockedWidgetBridgeMessage({ ...imageEvent, params: { src: external } }),
      ).toBeDefined();
      expect(isSafeWidgetImage({ src, images: [{ src }, { src: external }] })).toBe(false);
    }
    expect(isSafeWidgetImage({ src, images: [null] })).toBe(false);
  });
});

it("returns busy ahead of focus and activation while another send is open", async () => {
  const first = confirmBotSend({
    instanceId: "first",
    view: {} as Window,
    botName: "Build bot",
    text: "First message",
  });
  const confirm = vi.fn();
  const send = vi.fn();
  const hasActivation = vi.fn(() => false);
  try {
    expect(
      await sendWidgetMessage({
        text: "Second message",
        hasActivation,
        canSend: () => true,
        isCurrent: () => true,
        confirm,
        send,
      }),
    ).toEqual({ sent: false, reason: "busy" });
    expect(hasActivation).not.toHaveBeenCalled();
    expect(confirm).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
  } finally {
    cancelBotSend("first");
    await first;
  }
});

it("passes the same trimmed text to the approval dialog and send path", async () => {
  const confirm = vi.fn(async () => true);
  const send = vi.fn(async () => null);
  const trimmed = "First line\n\n  Indented second line";
  expect(
    await sendWidgetMessage({
      text: `  
${trimmed} 	
`,
      hasActivation: () => true,
      canSend: () => true,
      isCurrent: () => true,
      confirm,
      send,
    }),
  ).toEqual({ sent: true });
  expect(confirm).toHaveBeenCalledExactlyOnceWith(trimmed);
  expect(send).toHaveBeenCalledExactlyOnceWith(trimmed);
});
