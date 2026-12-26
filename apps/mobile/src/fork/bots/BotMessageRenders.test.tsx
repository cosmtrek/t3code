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

vi.mock("@react-navigation/native", () => ({ useNavigation: () => ({ navigate: vi.fn() }) }));
vi.mock("../../components/ui/AppText", () => ({
  AppText: ({ children }: { children: ReactNode }) => <span>{children}</span>,
}));
vi.mock("../../components/ui/AppSymbol", () => ({ SymbolView: () => null }));
vi.mock("react-native", () => ({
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
vi.mock("uniwind", () => ({
  useResolveClassNames: () => ({ color: "#888" }),
}));
vi.mock("../../features/threads/HtmlRenderWebView", () => ({
  ThreadHtmlRender: (props: {
    render: { attachmentId: string; title: string };
    threadId: string | undefined;
    frameWidth: number;
    iconColor: string;
    dynamicHeight: boolean;
  }) => (
    <section
      data-thread={props.threadId}
      data-width={props.frameWidth}
      data-icon={props.iconColor}
      data-dynamic={props.dynamicHeight}
    >
      {props.render.title}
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

  measure(80);
  expect(container.querySelector("button")).toBeNull();
  expect(clip.style.maxHeight).toBe("");

  measure(260);
  act(() => container.querySelector("button")!.click());
  expect(container.querySelector("button")?.textContent).toBe("Show less");
  expect(clip.style.maxHeight).toBe("");
});
