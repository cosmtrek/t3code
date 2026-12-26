import * as NodeVM from "node:vm";
import { describe, it, expect, vi } from "vite-plus/test";
import { injectWidgetDocument, SANDBOX_V2_MEASUREMENT_SCRIPT } from "./document.ts";

describe("widget document", () => {
  it("places one runtime before a script preceding the head and preserves the snapshot", () => {
    const content =
      '<!doctype html><!-- <script>ignored()</script> --><div data-value="<script>"></div><script>author()</script><head><script>bootstrap()</script></head>';
    const snapshot = {
      widgetId: "a",
      revision: 7,
      hasState: true,
      state: { text: "</script><>&\u2028\u2029" },
    };
    const html = injectWidgetDocument(content, snapshot);
    const at = html.indexOf("<script>author()");
    const runtimeStart = html.indexOf("<script>", html.indexOf("</div>")) + "<script>".length;
    const script = html.slice(runtimeStart, at - "</script>".length);
    expect(html.startsWith("<!doctype html>")).toBe(true);
    expect(html.slice(at)).toBe(
      "<script>author()</script><head><script>bootstrap()</script></head>",
    );
    expect(script).not.toContain("</script>");
    const postMessage = vi.fn();
    const window = { parent: { postMessage }, addEventListener: vi.fn() };
    NodeVM.runInNewContext(script, { window, TextEncoder });
    const ui = Reflect.get(window, "t3ui");
    expect(Object.isFrozen(ui)).toBe(true);
    expect(ui.getState()).toEqual(snapshot.state);
    ui.setState({ replacement: true });
    expect(ui.getState()).toEqual({ replacement: true });
    expect(() => ui.setState(undefined)).toThrow("Widget state must be JSON.");
    expect(() => ui.setState("你".repeat(22_000))).toThrow("64 KiB");
    expect(postMessage.mock.calls.map(([message]) => message.method)).toEqual([
      "t3ui/ready",
      "t3ui/state-change",
    ]);
  });

  it("ignores a template end tag inside a quoted attribute", () => {
    const inert = `<!doctype html><template><div data-example="</template>" title='</template>'><script>inert()</script></div></template>`;
    const author = "<script>window.t3ui.getState()</script>";
    const html = injectWidgetDocument(inert + author, {
      widgetId: "widget",
      revision: 0,
      hasState: false,
      state: null,
    });
    expect(html.startsWith(inert + "<script>")).toBe(true);
    expect(html.endsWith("</script>" + author)).toBe(true);
    const window = { addEventListener: vi.fn() };
    Object.assign(window, { parent: window });
    NodeVM.runInNewContext(html.slice(inert.length + 8, -(author.length + 9)), {
      window,
      TextEncoder,
    });
    expect(Reflect.get(window, "t3ui").getState()).toBeUndefined();
  });

  it("keeps writes from reentrant listeners in client sequence order", () => {
    const postMessage = vi.fn();
    const window = { parent: { postMessage }, addEventListener: vi.fn() };
    const html = injectWidgetDocument("<!doctype html>", {
      widgetId: "widget",
      revision: 0,
      hasState: false,
      state: null,
    });
    NodeVM.runInNewContext(html.slice(html.indexOf("<script>") + 8, -9), { window, TextEncoder });
    const ui = Reflect.get(window, "t3ui");
    ui.onStateChange((state: unknown) => {
      if (state === 1) ui.setState(2);
    });
    ui.setState(1);
    expect(postMessage.mock.calls.slice(1).map(([message]) => message.params)).toEqual([
      { widgetId: "widget", state: 1, clientSeq: 1 },
      { widgetId: "widget", state: 2, clientSeq: 2 },
    ]);
  });

  it("installs a local measurement stub without messaging the host", async () => {
    const window = { ReactNativeWebView: { postMessage: vi.fn() } };
    NodeVM.runInNewContext(SANDBOX_V2_MEASUREMENT_SCRIPT, { window, TextEncoder });
    const ui = Reflect.get(window, "t3ui");
    expect(ui.getState("default")).toBe("default");
    ui.setState(null);
    expect(ui.getState("default")).toBeNull();
    expect(await ui.sendMessage("a")).toEqual({ sent: false, reason: "preview" });
    expect(window.ReactNativeWebView.postMessage).not.toHaveBeenCalled();
  });
});
