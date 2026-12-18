import "~/index.css";
import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { useState } from "react";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { render } from "../../../test/render";
import ChatMarkdown from "../../components/ChatMarkdown";
import { OpenFileInPanelContext } from "../openFileInPanel";
import { BotWorkspacePanel, DETAIL_VIEWS, useBotWorkspace } from "./BotWorkspacePanel";
import { BOT_PANEL_WIDTHS_STORAGE_KEY, useBotWorkspaceStore } from "./botWorkspaceStore";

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
    <div className="relative flex h-dvh w-full">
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
    localStorage.removeItem(BOT_PANEL_WIDTHS_STORAGE_KEY);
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
    expect(document.querySelector("aside")?.getAttribute("data-bot-workspace-tier")).toBe(
      "overview",
    );

    await page.getByRole("link", { name: "first" }).click();
    await expect
      .element(page.getByRole("tabpanel"))
      .toHaveTextContent(panelText("/workspace/a.ts", 4, targetKind));
    expect(document.querySelector("aside")?.getAttribute("data-bot-workspace-tier")).toBe("detail");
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

it("supports accessible keyboard resizing per width tier and narrow overlay backdrop", async () => {
  localStorage.removeItem(BOT_PANEL_WIDTHS_STORAGE_KEY);
  useBotWorkspaceStore.setState({ byBot: {} });
  await page.viewport(1440, 900);
  await using _screen = await render(<Harness threadId="work-thread" />);

  const separator = page.getByRole("separator", { name: "Resize workspace" });
  await expect.element(separator).toHaveAttribute("aria-valuenow", "380");
  await expect.element(separator).toHaveAttribute("aria-valuemin", "300");
  await expect.element(separator).toHaveAttribute("aria-valuemax", "520");

  separator.element().focus();
  await userEvent.keyboard("{ArrowLeft}");
  await expect.element(separator).toHaveAttribute("aria-valuenow", "396");
  await userEvent.keyboard("{Enter}");
  await expect.element(separator).toHaveAttribute("aria-valuenow", "380");

  // Opening a file switches to detail tier (default 560, bounds 420–840).
  await page.getByRole("button", { name: "Second file", exact: true }).click();
  await expect.element(separator).toHaveAttribute("aria-valuenow", "560");
  await expect.element(separator).toHaveAttribute("aria-valuemin", "420");
  await expect.element(separator).toHaveAttribute("aria-valuemax", "840");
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
