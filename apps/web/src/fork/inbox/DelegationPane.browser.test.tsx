import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { describe, expect, it, vi } from "vite-plus/test";
import { page as browserPage } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../../test/render";
import type { DelegationDetail, InboxMessage } from "../types";
import { useQuietThreadShell } from "../../state/entities";
import { DelegationPane } from "./DelegationPane";
import { DelegationHeader } from "./InboxPage";

const environmentId = EnvironmentId.make("env");

vi.mock(import("../../state/entities"), async (original) => ({
  ...(await original()),
  useQuietThreadShell: vi.fn(() => null),
}));

const profile = vi.hoisted(() => ({
  items: [
    {
      id: 1,
      title: "Which one?",
      status: "open",
      note: "Checked both builds.\nThe second one is the fix.",
      initialInstructions: "Check both builds.",
      updatedAt: "2026-11-30T10:05:00.000Z",
      setAside: false,
      followUp: { delegationId: "follow-up" },
    },
  ],
  threads: [],
  routines: [],
}));

vi.mock(import("../useForkResource"), async (original) => ({
  ...(await original()),
  useForkResource: ((_: unknown, path: string | null) => ({
    data: path ? profile : null,
    error: null,
    loading: false,
    refresh: async () => {},
  })) as never,
}));

const message: InboxMessage = {
  id: "m1",
  createdAt: "2026-11-30T10:00:00.000Z",
  author: { id: "u1", name: "Ada", isSelf: false },
  mentionsSelf: false,
  text: "Which one should ship?",
  attachments: [],
  links: [],
};

const detail = (hasDraft: boolean): DelegationDetail => ({
  delegation: {
    id: "follow-up",
    channelId: "ch1",
    conversationId: "c1",
    conversationName: "Team",
    anchorMessageId: message.id,
    scope: "chain",
    preview: message.text,
    createdAt: message.createdAt,
    thread: null,
    handler: { kind: "bot", id: "ops", name: "Ops" },
    agentUnseen: false,
    hasDraft,
    lastSentAt: null,
    settledAt: null,
  },
  conversation: { id: "c1", name: "Team", kind: "group" },
  messages: [message],
  complete: true,
  rootMissing: false,
  stale: false,
  skipped: 0,
  canSend: true,
  draft: hasDraft ? "The second build." : null,
  previousThreads: [],
});

describe("DelegationPane for a Bot follow-up", () => {
  it("shows the source and the completed Bot result", async () => {
    const onShowMessage = vi.fn();
    await using screen = await render(
      <DelegationPane
        environmentId={environmentId}
        detail={{
          ...detail(false),
          delegation: { ...detail(false).delegation, handlerStatus: "done" },
        }}
        draftReply={null}
        sendingOff={false}
        onShowMessage={onShowMessage}
        onSendDraft={async () => null}
        onDiscardDraft={() => {}}
      />,
    );
    await screen.getByRole("button", { name: "Show source message" }).click();
    expect(onShowMessage).toHaveBeenCalledOnce();
    await expect.element(screen.getByText("Which one should ship?", { exact: true })).toBeVisible();
    const result = screen.getByRole("article", { name: "Result" });
    await expect.element(result.getByText(/The second one is the fix\./)).toBeVisible();
    await expect.element(result.getByText(/ · Done$/)).toBeVisible();
    await expect.element(screen.getByText("Picked up", { exact: true })).not.toBeInTheDocument();
    await expect
      .element(screen.getByText("Worker thread", { exact: true }))
      .not.toBeInTheDocument();
  });

  it("shows initial instructions while waiting for the first brief", async () => {
    const item = profile.items[0]!;
    const previous = item.note;
    item.note = item.initialInstructions;
    using _restore = {
      [Symbol.dispose]: () => {
        item.note = previous;
      },
    };
    await using screen = await render(
      <DelegationPane
        environmentId={environmentId}
        detail={detail(false)}
        draftReply={null}
        sendingOff={false}
        onSendDraft={async () => null}
        onDiscardDraft={() => {}}
      />,
    );
    await expect.element(screen.getByRole("article", { name: "Follow-up" })).toBeVisible();
    await expect.element(screen.getByText(item.initialInstructions, { exact: true })).toBeVisible();
    await expect.element(screen.getByText("Picked up", { exact: true })).not.toBeInTheDocument();
  });

  it("asks for the draft as an approval, and edits it in the reply box", async () => {
    const onSendDraft = vi.fn(async () => null);
    await using screen = await render(
      <DelegationPane
        environmentId={environmentId}
        detail={detail(true)}
        draftReply={{ text: "The second build.", target: "Replying to Ada: Which one…" }}
        sendingOff={false}
        onShowMessage={vi.fn()}
        onSendDraft={onSendDraft}
        onDiscardDraft={() => {}}
      />,
    );
    const draft = screen.getByRole("article", { name: "Draft reply" });
    const source = screen.getByRole("button", { name: "Show source message" });
    const progress = screen.getByRole("article", { name: "Follow-up" });
    await expect.element(progress).toBeVisible();
    expect(draft.element().compareDocumentPosition(source.element())).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    );
    expect(source.element().compareDocumentPosition(progress.element())).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    );
    await expect.element(draft.getByText("Needs you", { exact: true })).not.toBeInTheDocument();
    await expect.element(draft.getByText("Replying to Ada: Which one…")).toBeVisible();
    await draft.getByRole("button", { name: "Send and settle", exact: true }).click();
    expect(onSendDraft).toHaveBeenCalledWith("The second build.", true);

    await draft.getByRole("button", { name: "More send options" }).click();
    await browserPage.getByRole("menuitem", { name: "Send", exact: true }).click();
    expect(onSendDraft).toHaveBeenCalledWith("The second build.", false);

    await draft.getByRole("button", { name: "Edit" }).click();
    await expect
      .element(screen.getByRole("textbox", { name: "Draft reply" }))
      .toHaveValue("The second build.");
  });
});

const agentDetail: DelegationDetail = {
  ...detail(false),
  delegation: {
    ...detail(false).delegation,
    handler: null,
    thread: {
      threadId: "agent",
      projectId: "p",
      title: "Agent thread",
      status: "idle",
      createdAt: message.createdAt,
      detachedAt: null,
      runCompletedAt: null,
    },
  },
};

function AgentPane({ detail }: { readonly detail: DelegationDetail }) {
  return (
    <DelegationPane
      environmentId={environmentId}
      detail={detail}
      draftReply={null}
      sendingOff={false}
      onShowMessage={vi.fn()}
      onSendDraft={async () => null}
      onDiscardDraft={vi.fn()}
    />
  );
}

describe("DelegationPane for an agent follow-up", () => {
  it.each([
    ["Approval", "Review approval", { hasPendingApprovals: true }],
    ["Input", "Answer in thread", { hasPendingUserInput: true }],
  ] as const)(
    "pins a %s card above the message and opens the thread to act",
    async (title, action, pending) => {
      vi.mocked(useQuietThreadShell).mockReturnValue({
        id: ThreadId.make("agent"),
        ...pending,
      } as ReturnType<typeof useQuietThreadShell>);
      try {
        await using screen = await render(<AgentPane detail={agentDetail} />);
        const card = screen.getByRole("article", { name: title });
        const link = card.getByRole("link", { name: action });
        await expect.element(link).toHaveAttribute("href", "/env/agent");
        const source = screen.getByRole("button", { name: "Show source message" });
        expect(card.element().compareDocumentPosition(source.element())).toBe(
          Node.DOCUMENT_POSITION_FOLLOWING,
        );
        await expect
          .element(screen.getByRole("article", { name: "Follow-up" }))
          .not.toBeInTheDocument();
      } finally {
        vi.mocked(useQuietThreadShell).mockReturnValue(null);
      }
    },
  );

  it("shows the deletion notice when the server marks the link deleted", async () => {
    await using screen = await render(
      <AgentPane
        detail={{
          ...agentDetail,
          delegation: {
            ...agentDetail.delegation,
            thread: { ...agentDetail.delegation.thread!, status: "deleted" },
          },
        }}
      />,
    );
    await expect.element(screen.getByText("The thread was deleted.")).toBeVisible();
  });
});

describe("Delegation pane header", () => {
  it.each([
    {
      delegation: { ...agentDetail.delegation, settledAt: "2026-11-30T10:05:00.000Z" },
      action: "Reopen",
      open: "Open thread",
      name: "Agent",
      href: "/env/agent",
    },
    {
      delegation: { ...detail(true).delegation, handlerStatus: "done" as const },
      action: "Settle",
      open: "Open in Bot",
      name: "Ops",
      href: "/bots?environmentId=env&botId=ops",
    },
  ])(
    "shows only the handler name and three icon actions for $name",
    async ({ delegation, action, open, name, href }) => {
      const onSettle = vi.fn();
      const onClose = vi.fn();
      await using screen = await render(
        <DelegationHeader
          environmentId={environmentId}
          delegation={delegation}
          onSettle={onSettle}
          onClose={onClose}
        />,
      );
      const banner = screen.getByRole("banner");
      await expect.element(banner.getByRole("heading", { name, exact: true })).toBeVisible();
      expect(banner.element().textContent ?? "").not.toContain("Agent thread");
      expect(banner.element().textContent ?? "").not.toMatch(
        /Needs you|Working|Done|Waiting|Draft/,
      );
      const link = banner.getByRole("link", { name: open });
      await expect.element(link).toHaveAttribute("href", href);
      const buttons = banner.getByRole("button");
      await expect.element(buttons).toHaveLength(2);
      expect([link.element(), ...buttons.elements()].map((element) => element.textContent)).toEqual(
        ["", "", ""],
      );
      await banner.getByRole("button", { name: action }).click();
      expect(onSettle).toHaveBeenCalledWith(action === "Settle");
      await banner.getByRole("button", { name: "Close delegation" }).click();
      expect(onClose).toHaveBeenCalledOnce();
    },
  );
});
