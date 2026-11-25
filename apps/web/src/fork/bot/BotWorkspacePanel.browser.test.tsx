import "~/index.css";
import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { useState } from "react";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { render } from "../../../test/render";
import ChatMarkdown from "../../components/ChatMarkdown";
import { useRightPanelStore } from "../../rightPanelStore";
import { OpenFileInPanelContext } from "../openFileInPanel";
import { BotWorkspacePanel, useBotWorkspace } from "./BotWorkspacePanel";
import { useBotWorkspaceStore } from "./botWorkspaceStore";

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

function Harness({ threadId }: { threadId: string | null }) {
  const files = useBotWorkspace(EnvironmentId.make("test"), "bot", threadId, "/workspace");
  const [open, setOpen] = useState(true);
  return (
    <>
      <ChatMarkdown
        text="[first](/workspace/a.ts#L4)"
        cwd="/workspace"
        environmentId={EnvironmentId.make("test")}
        onOpenFileInPanel={(path, line) => {
          files.open(path, line);
          setOpen(true);
        }}
      />
      <button
        onClick={() => {
          files.open("/workspace/a.ts", 12);
          setOpen(true);
        }}
      >
        Reopen at line 12
      </button>
      <button onClick={() => files.open("/workspace/b.ts", 2)}>Second file</button>
      <button onClick={() => setOpen(!open)}>Toggle panel</button>
      {open && (
        <BotWorkspacePanel
          files={files}
          cwd="/workspace"
          name="Bot"
          hasThread={threadId !== null}
          overlay={false}
          workThreadAction={null}
          titlebarControls={null}
          onCloseFile={files.close}
        >
          <p>{files.page === "work" ? "Work content" : "Profile content"}</p>
        </BotWorkspacePanel>
      )}
    </>
  );
}

it.each([null, "work-thread"])(
  "opens files, reuses tabs and preserves them across profile and hide: %s",
  async (threadId) => {
    const previous = useRightPanelStore.getState().byThreadKey;
    using _store = {
      [Symbol.dispose]: () => useRightPanelStore.setState({ byThreadKey: previous }),
    };
    useRightPanelStore.setState({ byThreadKey: {} });
    useBotWorkspaceStore.setState({ byBot: {} });
    await using _screen = await render(<Harness threadId={threadId} />);
    await expect.element(page.getByText("Work content")).toBeVisible();
    await expect
      .element(page.getByRole("tab", { name: "Work", exact: true }))
      .toHaveAttribute("aria-selected", "true");
    await page.getByRole("link").filter({ hasText: "a.ts" }).click();
    await expect
      .element(page.getByRole("tabpanel"))
      .toHaveTextContent(panelText("/workspace/a.ts", 4, threadId ? "thread" : "workspace"));
    await page.getByRole("button", { name: "Second file", exact: true }).click();
    await page.getByRole("tab", { name: "Profile", exact: true }).click();
    await expect.element(page.getByText("Profile content")).toBeVisible();
    await page.getByRole("button", { name: "Toggle panel", exact: true }).click();
    await expect.element(page.getByRole("tablist")).not.toBeInTheDocument();
    await page.getByRole("button", { name: "Reopen at line 12", exact: true }).click();
    const targetKind = threadId ? "thread" : "workspace";
    await expect
      .element(page.getByRole("tabpanel"))
      .toHaveTextContent(panelText("/workspace/a.ts", 12, targetKind));
    await expect.element(page.getByRole("tab", { name: "a.ts", exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Close /workspace/a.ts", exact: true }).click();
    await expect
      .element(page.getByRole("tabpanel"))
      .toHaveTextContent(panelText("/workspace/b.ts", 2, targetKind));
    await page.getByRole("button", { name: "Close /workspace/b.ts", exact: true }).click();
    await expect
      .element(page.getByRole("tab", { name: "a.ts", exact: true }))
      .not.toBeInTheDocument();
    await expect.element(page.getByText("Profile content")).toBeVisible();
  },
);

it("keeps the selected file when draft tabs migrate to a work thread", async () => {
  const previous = useRightPanelStore.getState().byThreadKey;
  using _store = {
    [Symbol.dispose]: () => useRightPanelStore.setState({ byThreadKey: previous }),
  };
  useRightPanelStore.setState({ byThreadKey: {} });
  await using screen = await render(<Harness threadId={null} />);
  await page.getByRole("button", { name: "Reopen at line 12", exact: true }).click();
  await page.getByRole("button", { name: "Second file", exact: true }).click();
  await page.getByRole("tab", { name: "a.ts", exact: true }).click();
  // A restored surface can have an id from the previous store key.
  useRightPanelStore.setState((state) => ({
    byThreadKey: Object.fromEntries(
      Object.entries(state.byThreadKey).map(([key, panel]) => [
        key,
        {
          ...panel,
          activeSurfaceId: "file:legacy-a" as const,
          surfaces: panel.surfaces.map((surface) =>
            surface.kind === "file" && surface.relativePath === "/workspace/a.ts"
              ? { ...surface, id: "file:legacy-a" as const }
              : surface,
          ),
        },
      ]),
    ),
  }));
  await screen.rerender(<Harness threadId="work-thread" />);
  await expect
    .element(page.getByRole("tabpanel"))
    .toHaveTextContent(panelText("/workspace/a.ts", 12, "thread"));
  await screen.rerender(<Harness threadId="work-thread" />);
  await expect
    .element(page.getByRole("tabpanel"))
    .toHaveTextContent(panelText("/workspace/a.ts", 12, "thread"));
});

it("keeps overflowing tabs on one scrollable row without growing the header", async () => {
  const previous = useRightPanelStore.getState().byThreadKey;
  using _store = {
    [Symbol.dispose]: () => useRightPanelStore.setState({ byThreadKey: previous }),
  };
  useRightPanelStore.setState({ byThreadKey: {} });
  useBotWorkspaceStore.setState({ byBot: {} });
  await using _screen = await render(
    <div style={{ width: 300 }}>
      <Harness threadId={null} />
    </div>,
  );
  const header = document.querySelector("header")!;
  const height = header.getBoundingClientRect().height;
  await page.getByRole("button", { name: "Reopen at line 12", exact: true }).click();
  await page.getByRole("button", { name: "Second file", exact: true }).click();
  const strip = header.querySelector<HTMLElement>('[data-slot="scroll-area-viewport"]')!;
  await expect.poll(() => strip.scrollWidth).toBeGreaterThan(strip.clientWidth);
  expect(header.getBoundingClientRect().height).toBe(height);
  expect(strip.offsetHeight).toBe(strip.clientHeight);
  const stripBox = strip.getBoundingClientRect();
  const close = page.getByRole("button", { name: "Close /workspace/b.ts", exact: true }).element();
  await expect.poll(() => close.getBoundingClientRect().right).toBeLessThanOrEqual(stripBox.right);

  strip.scrollLeft = 0;
  strip.dispatchEvent(new WheelEvent("wheel", { deltaY: 100, cancelable: true }));
  expect(strip.scrollLeft).toBeGreaterThan(0);
});

function EmbeddedThreadHarness() {
  const files = useBotWorkspace(EnvironmentId.make("test"), "bot", "work-thread", "/workspace");
  return (
    <>
      <OpenFileInPanelContext value={files.open}>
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
        onCloseFile={files.close}
      >
        <p>Work content</p>
      </BotWorkspacePanel>
    </>
  );
}

it("opens a file link from an embedded thread in the bot panel, from that thread's folder", async () => {
  const previous = useRightPanelStore.getState().byThreadKey;
  using _store = {
    [Symbol.dispose]: () => useRightPanelStore.setState({ byThreadKey: previous }),
  };
  useRightPanelStore.setState({ byThreadKey: {} });
  useBotWorkspaceStore.setState({ byBot: {} });
  await using _screen = await render(<EmbeddedThreadHarness />);
  await page.getByRole("link").filter({ hasText: "SKILL.md" }).click();
  await expect
    .element(page.getByRole("tabpanel"))
    .toHaveTextContent(panelText("/repo/skills/SKILL.md", 3, "thread"));
});
