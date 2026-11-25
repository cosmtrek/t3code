import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import type { ReactNode } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";

import { BotMessageRenders } from "./BotMessageRenders";

vi.mock("react-native", () => ({
  View: (props: {
    children?: ReactNode;
    onLayout?: (event: { nativeEvent: { layout: { width: number } } }) => void;
  }) => (
    <div
      data-testid="frame"
      onClick={() => props.onLayout?.({ nativeEvent: { layout: { width: 320 } } })}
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
  }) => (
    <section data-thread={props.threadId} data-width={props.frameWidth} data-icon={props.iconColor}>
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
  const props = { environmentId: EnvironmentId.make("remote"), renders } as const;

  act(() => root.render(<BotMessageRenders {...props} workThreadId={ThreadId.make("work")} />));
  expect(container.querySelector("section")).toBeNull();

  act(() => container.querySelector<HTMLElement>("[data-testid=frame]")!.click());
  const pages = Array.from(container.querySelectorAll("section"));
  expect(pages.map((page) => page.textContent)).toEqual(["Mockup", "Chart"]);
  expect(pages[0]?.dataset).toMatchObject({ thread: "work", width: "320", icon: "#888" });

  act(() => root.render(<BotMessageRenders {...props} workThreadId={undefined} />));
  expect(container.querySelector("section")?.hasAttribute("data-thread")).toBe(false);
});
