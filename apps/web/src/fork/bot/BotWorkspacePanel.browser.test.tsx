import "~/index.css";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { useState } from "react";
import { expect, it, vi } from "vite-plus/test";
import { cdp, page, userEvent } from "vite-plus/test/browser";
import { render } from "../../../test/render";
import ChatMarkdown from "../../components/ChatMarkdown";
import { OpenFileInPanelContext } from "../openFileInPanel";
import { BotWorkspacePanel, DETAIL_VIEWS, useBotWorkspace } from "./BotWorkspacePanel";
import { BOT_PANEL_WIDTH_STORAGE_KEY, useBotWorkspaceStore } from "./botWorkspaceStore";

vi.mock(import("../../state/entities"), async (original) => ({
  ...(await original()),
  useProjects: () => [],
}));
vi.mock(import("../../state/server"), async (original) => {
  const actual = await original();
  const { Atom } = await import("effect/reactivity");
  const noConfig = Atom.make(null);
  return {
    ...actual,
    serverEnvironment: { ...actual.serverEnvironment, configValueAtom: () => noConfig },
  };
});

vi.mock("../../components/files/FilePreviewPanel", () => ({
  default: (props: {
    relativePath: string;
    revealLine: number;
    revealRequestId: number;
    composerDraftTarget: unknown;
  }) => (
    <div role="tabpanel" data-reveal={props.revealRequestId}>
      {props.relativePath}:{props.revealLine}:
      {typeof props.composerDraftTarget === "string" ? "workspace" : "thread"}
    </div>
  ),
}));

/** The mocked panel's text; the reveal request id is a global counter, so it is left out. */
const panelText = (path: string, line: number, kind: string) => `${path}:${line}:${kind}`;

function Harness({
  threadId,
  overlay = false,
}: {
  readonly threadId: string | null;
  readonly overlay?: boolean;
}) {
  const files = useBotWorkspace(EnvironmentId.make("test"), "bot", threadId, "/workspace");
  const [open, setOpen] = useState(true);
  return (
    <div className="relative flex h-dvh w-full [--workspace-titlebar-content-left:calc(2rem+16px)]">
      <div className="flex flex-1 flex-col gap-2 p-2">
        <ChatMarkdown
          text="[first](/workspace/a.ts#L4)"
          cwd="/workspace"
          environmentId={EnvironmentId.make("test")}
          onOpenFileInPanel={(path, line) => {
            files.openFile(path, line);
            setOpen(true);
          }}
        />
        <button
          type="button"
          onClick={() => {
            files.openFile("/workspace/a.ts", 12);
            setOpen(true);
          }}
        >
          Reopen at line 12
        </button>
        <button type="button" onClick={() => files.openFile("/workspace/b.ts", 2)}>
          Second file
        </button>
        <button type="button" onClick={() => setOpen(!open)}>
          Toggle panel
        </button>
      </div>
      {open ? (
        <BotWorkspacePanel
          files={files}
          cwd="/workspace"
          name="Bot"
          hasThread={threadId !== null}
          overlay={overlay}
          workThreadAction={null}
          titlebarControls={null}
          onCloseOverlay={() => setOpen(false)}
        >
          <p>{files.page === "work" ? "Work content" : "Profile content"}</p>
        </BotWorkspacePanel>
      ) : null}
    </div>
  );
}

it.each([null, "work-thread"])(
  "uses a fixed Work|Profile root switcher and pushes files onto the unified Back stack: %s",
  async (threadId) => {
    localStorage.removeItem(BOT_PANEL_WIDTH_STORAGE_KEY);
    useBotWorkspaceStore.setState({ byBot: {} });
    await page.viewport(1440, 900);
    await using _screen = await render(<Harness threadId={threadId} />);
    const targetKind = threadId ? "thread" : "workspace";

    await expect.element(page.getByText("Work content")).toBeVisible();
    await expect
      .element(page.getByRole("tab", { name: "Work", exact: true }))
      .toHaveAttribute("aria-selected", "true");
    await expect.element(page.getByRole("tab", { name: "Profile", exact: true })).toBeVisible();
    expect(Object.keys(DETAIL_VIEWS)).toEqual(["thread", "file", "memory", "skill", "preview"]);
    expect(document.querySelectorAll('[role="tab"]')).toHaveLength(2);
    const panel = document.querySelector("aside")!;
    const rootWidth = panel.getBoundingClientRect().width;
    expect(rootWidth).toBe(420);

    await page.getByRole("link", { name: "first" }).click();
    await expect
      .element(page.getByRole("tabpanel"))
      .toHaveTextContent(panelText("/workspace/a.ts", 4, targetKind));
    expect(panel.getBoundingClientRect().width).toBe(rootWidth);
    // No horizontal file tab bar; detail header shows Back + Close detail.
    await expect.element(page.getByRole("tablist")).not.toBeInTheDocument();

    await page.getByRole("button", { name: "Second file", exact: true }).click();
    await expect
      .element(page.getByRole("tabpanel"))
      .toHaveTextContent(panelText("/workspace/b.ts", 2, targetKind));

    // Recent files dropdown switches files without adding a tab strip.
    await page.getByRole("button", { name: "Recent files", exact: true }).click();
    await page.getByRole("menuitem", { name: "a.ts" }).click();
    await expect
      .element(page.getByRole("tabpanel"))
      .toHaveTextContent(panelText("/workspace/a.ts", 4, targetKind));

    // Reopening the same file at line 12 updates top entry in place.
    await page.getByRole("button", { name: "Reopen at line 12", exact: true }).click();
    await expect
      .element(page.getByRole("tabpanel"))
      .toHaveTextContent(panelText("/workspace/a.ts", 12, targetKind));

    // Back pops back to a.ts (first stack entry), then Escape pops to root Work.
    await page.getByRole("button", { name: "Back", exact: true }).click();
    await expect
      .element(page.getByRole("tabpanel"))
      .toHaveTextContent(panelText("/workspace/a.ts", 4, targetKind));
    await userEvent.keyboard("{Escape}");
    await expect.element(page.getByText("Work content")).toBeVisible();
    await expect.element(page.getByRole("tablist")).toBeVisible();
  },
);

it("resizes within the current container and restores the saved width when it grows", async () => {
  localStorage.removeItem(BOT_PANEL_WIDTH_STORAGE_KEY);
  useBotWorkspaceStore.setState({ byBot: {} });
  await page.viewport(1440, 900);
  await using _screen = await render(<Harness threadId="work-thread" />);

  const panel = document.querySelector("aside")!;
  const parent = panel.parentElement!;
  const separator = page.getByRole("separator", { name: "Resize workspace" });
  await expect.element(separator).toHaveAttribute("aria-valuenow", "420");
  await expect.element(separator).toHaveAttribute("aria-valuemin", "300");
  await expect.element(separator).toHaveAttribute("aria-valuemax", "1020");

  separator.element().focus();
  await userEvent.keyboard("{ArrowLeft}");
  await expect.element(separator).toHaveAttribute("aria-valuenow", "436");
  expect(localStorage.getItem(BOT_PANEL_WIDTH_STORAGE_KEY)).toBe("436");

  await page.getByRole("button", { name: "Second file", exact: true }).click();
  expect(panel.getBoundingClientRect().width).toBe(436);
  await page.getByRole("button", { name: "Back", exact: true }).click();
  expect(panel.getBoundingClientRect().width).toBe(436);

  parent.style.width = "760px";
  await expect.element(separator).toHaveAttribute("aria-valuemax", "340");
  await expect.element(separator).toHaveAttribute("aria-valuenow", "340");
  expect(panel.getBoundingClientRect().width).toBe(340);
  expect(localStorage.getItem(BOT_PANEL_WIDTH_STORAGE_KEY)).toBe("436");

  parent.style.removeProperty("width");
  await expect.element(separator).toHaveAttribute("aria-valuenow", "436");
  separator.element().focus();
  await userEvent.keyboard("{ArrowRight}");
  await expect.element(separator).toHaveAttribute("aria-valuenow", "420");
  await userEvent.keyboard("{ArrowLeft}{Enter}");
  await expect.element(separator).toHaveAttribute("aria-valuenow", "420");
  expect(localStorage.getItem(BOT_PANEL_WIDTH_STORAGE_KEY)).toBe("420");
});

it("keeps the saved width after dragging against the dynamic maximum", async () => {
  localStorage.setItem(BOT_PANEL_WIDTH_STORAGE_KEY, "900");
  using _clearWidth = {
    [Symbol.dispose]: () => localStorage.removeItem(BOT_PANEL_WIDTH_STORAGE_KEY),
  };
  useBotWorkspaceStore.setState({ byBot: {} });
  await page.viewport(1020, 900);
  await using _screen = await render(<Harness threadId="work-thread" />);

  const separator = page.getByRole("separator", { name: "Resize workspace" });
  const panel = document.querySelector("aside")!;
  await expect.element(separator).toHaveAttribute("aria-valuemax", "600");
  await expect.element(separator).toHaveAttribute("aria-valuenow", "600");

  const handle = separator.element().getBoundingClientRect();
  const frame = window.frameElement?.getBoundingClientRect();
  const x = handle.left + handle.width / 2 + (frame?.left ?? 0);
  const y = handle.top + 40 + (frame?.top ?? 0);
  const mouse = (type: "mousePressed" | "mouseMoved" | "mouseReleased", delta: number) =>
    cdp().send("Input.dispatchMouseEvent", {
      type,
      x: x + delta,
      y,
      button: "left",
      buttons: type === "mouseReleased" ? 0 : 1,
      clickCount: 1,
    });

  await mouse("mousePressed", 0);
  try {
    await mouse("mouseMoved", 40);
    await expect.element(separator).toHaveAttribute("aria-valuenow", "560");
    expect(panel.getBoundingClientRect().width).toBe(560);
    expect(localStorage.getItem(BOT_PANEL_WIDTH_STORAGE_KEY)).toBe("900");
    await mouse("mouseMoved", -40);
    await expect.element(separator).toHaveAttribute("aria-valuenow", "600");
  } finally {
    await mouse("mouseReleased", -40);
  }
  expect(panel.getBoundingClientRect().width).toBe(600);
  expect(localStorage.getItem(BOT_PANEL_WIDTH_STORAGE_KEY)).toBe("900");

  await page.viewport(1440, 900);
  await expect.element(separator).toHaveAttribute("aria-valuenow", "900");
  expect(panel.getBoundingClientRect().width).toBe(900);
});

it("reads a legacy width and clamps the overlay to the resolved titlebar inset", async () => {
  const legacy = JSON.stringify({ overview: 960, detail: 560 });
  localStorage.setItem(BOT_PANEL_WIDTH_STORAGE_KEY, legacy);
  using _clearWidth = {
    [Symbol.dispose]: () => localStorage.removeItem(BOT_PANEL_WIDTH_STORAGE_KEY),
  };
  useBotWorkspaceStore.setState({ byBot: {} });
  await page.viewport(900, 768);
  await using _screen = await render(<Harness threadId="work-thread" overlay />);

  const separator = page.getByRole("separator", { name: "Resize workspace" });
  const panel = document.querySelector("aside")!;
  await expect.element(separator).toHaveAttribute("aria-valuemax", "852");
  await expect.element(separator).toHaveAttribute("aria-valuenow", "852");
  expect(panel.getBoundingClientRect().width).toBe(852);
  expect(localStorage.getItem(BOT_PANEL_WIDTH_STORAGE_KEY)).toBe(legacy);

  await page.viewport(1100, 768);
  await expect.element(separator).toHaveAttribute("aria-valuenow", "960");
  expect(panel.getBoundingClientRect().width).toBe(960);
  separator.element().focus();
  await userEvent.keyboard("{ArrowRight}");
  await expect.element(separator).toHaveAttribute("aria-valuenow", "944");
  expect(localStorage.getItem(BOT_PANEL_WIDTH_STORAGE_KEY)).toBe("944");
});

it("closes overlay panel when clicking the narrow backdrop", async () => {
  useBotWorkspaceStore.setState({ byBot: {} });
  await page.viewport(1024, 768);
  await using _screen = await render(<Harness threadId="work-thread" overlay />);
  const backdrop = document.querySelector<HTMLElement>("[data-bot-workspace-backdrop]")!;
  expect(backdrop).not.toBeNull();
  backdrop.click();
  await expect.element(page.getByRole("tablist")).not.toBeInTheDocument();
});

function EmbeddedThreadHarness() {
  const files = useBotWorkspace(EnvironmentId.make("test"), "bot", "work-thread", "/workspace");
  return (
    <>
      <OpenFileInPanelContext value={files.openFile}>
        <ChatMarkdown
          text="[SKILL.md](/repo/skills/SKILL.md#L3)"
          cwd="/repo"
          environmentId={EnvironmentId.make("test")}
          threadRef={{ environmentId: EnvironmentId.make("test"), threadId: ThreadId.make("w") }}
        />
      </OpenFileInPanelContext>
      <BotWorkspacePanel
        files={files}
        cwd="/workspace"
        name="Bot"
        hasThread
        overlay={false}
        workThreadAction={null}
        titlebarControls={null}
      >
        <p>Work content</p>
      </BotWorkspacePanel>
    </>
  );
}

it("opens a file link from an embedded thread in the bot panel, from that thread's folder", async () => {
  useBotWorkspaceStore.setState({ byBot: {} });
  await using _screen = await render(<EmbeddedThreadHarness />);
  await page.getByRole("link").filter({ hasText: "SKILL.md" }).click();
  await expect
    .element(page.getByRole("tabpanel"))
    .toHaveTextContent(panelText("/repo/skills/SKILL.md", 3, "thread"));
});
