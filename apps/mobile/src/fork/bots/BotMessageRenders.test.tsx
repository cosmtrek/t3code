import * as NodeVM from "node:vm";
import { CONTENT_HEIGHT_SCRIPT } from "../../features/threads/htmlRenderContentHeight";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { CSSProperties, ReactNode } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";

import {
  activateBotRender,
  botRenderKey,
  emptyBotRenderPool,
  updateBotRenderPool,
} from "./botRenderPool";
import type { BotChatMessage } from "@t3tools/fork-client/bots";
import { BotMessageRenders } from "./BotMessageRenders";
import { ClampedRoutineReports } from "./ClampedRoutineReports";

const mocks = vi.hoisted(() => ({
  navigate: vi.fn(),
  flush: vi.fn(),
  cite: vi.fn(),
  document: vi.fn(() => ({ uri: undefined, retry: vi.fn(), onBridgeMessage: vi.fn() })),
}));
vi.mock("@react-navigation/native", () => ({
  useNavigation: () => ({ navigate: mocks.navigate, isFocused: () => true }),
}));
vi.mock("../ui/botWidgetStateStore", () => ({ botWidgetStateStore: { flush: mocks.flush } }));
vi.mock("../ui/citeBotHtmlRender", () => ({ citeBotHtmlRender: mocks.cite }));
vi.mock("../ui/useBotWidgetDocument", () => ({ useBotWidgetDocument: mocks.document }));
vi.mock("../../components/ui/AppText", () => ({
  AppText: ({ children }: { children: ReactNode }) => <span>{children}</span>,
}));
vi.mock("../../components/ui/AppSymbol", () => ({ SymbolView: () => null }));
vi.mock("react-native", () => ({
  Platform: { OS: "ios" },
  Pressable: (props: { children?: ReactNode; onPress: () => void; accessibilityLabel: string }) => (
    <button aria-label={props.accessibilityLabel} onClick={props.onPress}>
      {props.children}
    </button>
  ),
  View: (props: {
    children?: ReactNode;
    onLayout?: (event: { nativeEvent: { layout: { width: number; height: number } } }) => void;
    style?: CSSProperties;
  }) => (
    <div
      data-testid="frame"
      style={props.style}
      onClick={(event) =>
        props.onLayout?.({ nativeEvent: { layout: { width: 320, height: event.detail } } })
      }
    >
      {props.children}
    </div>
  ),
}));
vi.mock("react-native-svg", () => ({
  default: ({ children }: { children: ReactNode }) => <svg>{children}</svg>,
  Defs: ({ children }: { children: ReactNode }) => <defs>{children}</defs>,
  LinearGradient: ({ children }: { children: ReactNode }) => (
    <linearGradient>{children}</linearGradient>
  ),
  Rect: () => <rect />,
  Stop: ({ stopColor, stopOpacity }: { stopColor: string; stopOpacity: number }) => (
    <stop stopColor={stopColor} stopOpacity={stopOpacity} />
  ),
}));
vi.mock("uniwind", () => ({
  useResolveClassNames: () => ({ color: "#888", backgroundColor: "#f7f7f7" }),
}));
vi.mock("../../features/threads/HtmlRenderWebView", () => ({
  ThreadHtmlRender: (props: {
    render: { attachmentId: string; title: string };
    threadId: string | undefined;
    frameWidth: number;
    iconColor: string;
    dynamicHeight: boolean;
    onOpenFullscreen: () => void;
    onCite: (text: string) => boolean;
  }) => (
    <section
      data-thread={props.threadId}
      data-width={props.frameWidth}
      data-icon={props.iconColor}
      data-dynamic={props.dynamicHeight}
    >
      {props.render.title}
      <button aria-label="Fullscreen" onClick={props.onOpenFullscreen} />
      <button aria-label="Cite" onClick={() => props.onCite("selected")} />
    </section>
  ),
}));

it("draws each html_render page at the measured width, tied to the work thread when there is one", () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  using _restoreGlobals = { [Symbol.dispose]: () => vi.unstubAllGlobals() };
  const container = document.createElement("div");
  const root = createRoot(container);
  using _unmount = { [Symbol.dispose]: () => act(() => root.unmount()) };
  const renders = [
    { attachmentId: "page-1", title: "Mockup", height: 400 },
    { attachmentId: "page-2", title: "Chart", height: 300 },
  ];
  const onActivate = vi.fn();
  const props = {
    environmentId: EnvironmentId.make("remote"),
    renders,
    messageId: "m",
    botId: "bot",
    botName: "Release Watcher",
    activeRenders: new Set(renders.map((page) => botRenderKey("m", page.attachmentId))),
    onActivate,
  } as const;

  act(() => root.render(<BotMessageRenders {...props} workThreadId={ThreadId.make("work")} />));
  expect(container.querySelector("section")).toBeNull();

  act(() => container.querySelector<HTMLElement>("[data-testid=frame]")!.click());
  const pages = Array.from(container.querySelectorAll("section"));
  expect(pages.map((page) => page.textContent)).toEqual(["Mockup", "Chart"]);
  expect(pages[0]?.dataset).toMatchObject({
    thread: "work",
    width: "320",
    icon: "#888",
    dynamic: "true",
  });

  act(() => root.render(<BotMessageRenders {...props} workThreadId={undefined} />));
  expect(container.querySelector("section")?.hasAttribute("data-thread")).toBe(false);
});

it("prioritizes manually loaded pages and evicts the least recent one at capacity", () => {
  const message = (id: string): BotChatMessage => ({
    id,
    role: "bot",
    text: "",
    createdAt: "",
    turnRunId: null,
    renders: [{ attachmentId: "page", title: id, height: 480 }],
  });
  const messages = ["a", "b", "c", "d"].map(message);
  const initial = updateBotRenderPool(emptyBotRenderPool, messages);
  expect([...initial.active]).toEqual(["d:page", "c:page"]);
  const manual = ["a", "b", "c"].reduce(
    (pool, id) => activateBotRender(pool, id + ":page"),
    initial,
  );
  const updated = [...messages, message("e"), message("f")];
  const latest = updateBotRenderPool(manual, updated);
  expect([...latest.active]).toEqual(["c:page", "b:page", "a:page", "f:page"]);
  expect(updateBotRenderPool(latest, [message("older"), ...updated])).toBe(latest);
  const full = activateBotRender(latest, "d:page");
  expect([...activateBotRender(full, "e:page").active]).toEqual([
    "e:page",
    "d:page",
    "c:page",
    "b:page",
  ]);
});

it("reports the HTML layout box including margins, shrinks, and filters one-pixel movement", () => {
  let htmlHeight = 260;
  let nextFrame: (() => void) | undefined;
  let resize: (() => void) | undefined;
  const postMessage = vi.fn();
  NodeVM.runInNewContext(CONTENT_HEIGHT_SCRIPT, {
    document: {
      documentElement: { getBoundingClientRect: () => ({ height: htmlHeight }) },
      body: { offsetHeight: 70, getBoundingClientRect: () => ({ top: 16 }) },
      createRange: () => ({
        selectNodeContents: () => {},
        getBoundingClientRect: () => ({ bottom: 96 }),
      }),
    },
    getComputedStyle: () => ({ paddingTop: "8px", paddingBottom: "8px" }),
    MutationObserver: class {
      observe() {}
    },
    requestAnimationFrame: (callback: () => void) => {
      nextFrame = callback;
      return 1;
    },
    window: {
      ReactNativeWebView: { postMessage },
      addEventListener: (event: string, callback: () => void) => {
        if (event === "resize") resize = callback;
      },
    },
  });
  nextFrame?.();
  htmlHeight = 110;
  resize?.();
  nextFrame?.();
  htmlHeight = 109;
  resize?.();
  nextFrame?.();
  expect(postMessage.mock.calls.map(([data]) => JSON.parse(data))).toEqual(
    [260, 110].map((height) => ({
      jsonrpc: "2.0",
      method: "ui/notifications/size-changed",
      params: { height },
    })),
  );
});

it("updates the routine disclosure when a render resizes while the report is collapsed", () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  using _restoreGlobals = { [Symbol.dispose]: () => vi.unstubAllGlobals() };
  const container = document.createElement("div");
  const root = createRoot(container);
  using _unmount = { [Symbol.dispose]: () => act(() => root.unmount()) };
  act(() => root.render(<ClampedRoutineReports>Routine report</ClampedRoutineReports>));

  const content = container.querySelector<HTMLElement>(
    "[data-testid=frame] [data-testid=frame] [data-testid=frame]",
  )!;
  const clip = content.parentElement!;
  const measure = (height: number) =>
    act(() => content.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: height })));

  measure(480);
  expect(clip.style.overflow).toBe("scroll");
  expect(container.querySelector("button")?.textContent).toBe("Show more");
  expect(container.querySelector("stop[stop-opacity='1']")?.getAttribute("stop-color")).toBe(
    "#f7f7f7",
  );

  measure(80);
  expect(container.querySelector("button")).toBeNull();
  expect(container.querySelector("svg")).toBeNull();
  expect(clip.style.maxHeight).toBe("");

  measure(260);
  act(() => container.querySelector("button")!.click());
  expect(container.querySelector("button")?.textContent).toBe("Show less");
  expect(clip.style.maxHeight).toBe("");
});

it("opens an evicted and active render with identical verified route inputs and cites into the Bot", () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  using _restoreGlobals = { [Symbol.dispose]: () => vi.unstubAllGlobals() };
  const container = document.createElement("div");
  const root = createRoot(container);
  using _unmount = { [Symbol.dispose]: () => act(() => root.unmount()) };
  const props = {
    environmentId: EnvironmentId.make("env"),
    botId: "bot",
    botName: "Release Watcher",
    messageId: "message",
    workThreadId: ThreadId.make("work"),
    renders: [
      { attachmentId: "asset", widgetId: "widget", sandboxVersion: 2, title: "Demo", height: 480 },
    ],
    onActivate: vi.fn(),
  };
  mocks.navigate.mockClear();
  mocks.flush.mockClear();
  act(() => root.render(<BotMessageRenders {...props} activeRenders={new Set()} />));
  act(() => container.querySelector<HTMLElement>('[aria-label="Open Demo fullscreen"]')!.click());
  act(() => container.querySelector<HTMLElement>('[aria-label="Load Demo inline"]')!.click());
  expect(props.onActivate).toHaveBeenCalledWith("message:asset");
  act(() => container.querySelector<HTMLElement>("[data-testid=frame]")!.click());
  act(() =>
    root.render(<BotMessageRenders {...props} activeRenders={new Set(["message:asset"])} />),
  );
  act(() => container.querySelector<HTMLElement>('[aria-label="Fullscreen"]')!.click());
  act(() => container.querySelector<HTMLElement>('[aria-label="Cite"]')!.click());
  expect(mocks.navigate).toHaveBeenCalledTimes(2);
  expect(mocks.navigate.mock.calls[0]).toEqual(mocks.navigate.mock.calls[1]);
  expect(mocks.navigate).toHaveBeenCalledWith(
    "ThreadAttachment",
    expect.objectContaining({
      attachmentId: "asset",
      threadId: "work",
      forkBotId: "bot",
      forkMessageId: "message",
      forkWidgetId: "widget",
      forkSandboxVersion: "2",
    }),
  );
  expect(mocks.flush.mock.calls).toEqual([
    ["env", "widget"],
    ["env", "widget"],
  ]);
  expect(mocks.cite).toHaveBeenCalledWith("env", "bot", "message", "selected");
});
