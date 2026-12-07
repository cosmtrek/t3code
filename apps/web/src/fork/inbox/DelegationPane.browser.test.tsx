import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { describe, expect, it, vi } from "vite-plus/test";

import "~/index.css";
import { render } from "../../../test/render";
import type { DelegationDetail, InboxMessage } from "../types";
import { useQuietThreadShell, useThreadVisibleTurnItems } from "../../state/entities";
import { DelegationPane } from "./DelegationPane";
import { FollowUpMarker } from "./FollowUpMarker";
import { DelegationHeader } from "./InboxPage";

const environmentId = EnvironmentId.make("env");

vi.mock(import("../../state/entities"), async (original) => {
  const entities = await original();
  return {
    ...entities,
    useQuietThreadShell: vi.fn(() => null),
    useThreadVisibleTurnItems: vi.fn(entities.useThreadVisibleTurnItems),
  };
});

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

const detail = (): DelegationDetail => ({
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
    lastSentAt: null,
    settledAt: null,
  },
  conversation: { id: "c1", name: "Team", kind: "group" },
  messages: [message],
  complete: true,
  rootMissing: false,
  stale: false,
  skipped: 0,
  previousThreads: [],
});

describe("DelegationPane for a Bot follow-up", () => {
  it("shows the source and the completed Bot result", async () => {
    const onShowMessage = vi.fn();
    await using screen = await render(
      <DelegationPane
        environmentId={environmentId}
        detail={{
          ...detail(),
          delegation: { ...detail().delegation, handlerStatus: "done" },
        }}
        onShowMessage={onShowMessage}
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
      <DelegationPane environmentId={environmentId} detail={detail()} />,
    );
    await expect.element(screen.getByRole("article", { name: "Follow-up" })).toBeVisible();
    await expect.element(screen.getByText(item.initialInstructions, { exact: true })).toBeVisible();
    await expect.element(screen.getByText("Picked up", { exact: true })).not.toBeInTheDocument();
  });
});

const agentDetail: DelegationDetail = {
  ...detail(),
  delegation: {
    ...detail().delegation,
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
  return <DelegationPane environmentId={environmentId} detail={detail} onShowMessage={vi.fn()} />;
}

describe("DelegationPane for an agent follow-up", () => {
  it.each([
    ["Approval", { hasPendingApprovals: true }],
    ["Input", { hasPendingUserInput: true }],
  ] as const)(
    "keeps %s status under the source without a separate action card",
    async (title, pending) => {
      vi.mocked(useQuietThreadShell).mockReturnValue({
        id: ThreadId.make("agent"),
        ...pending,
      } as ReturnType<typeof useQuietThreadShell>);
      try {
        await using screen = await render(<AgentPane detail={agentDetail} />);
        const source = screen.getByRole("button", { name: "Show source message" });
        const status = screen.getByRole("article", { name: "Follow-up" });
        await expect.element(status.getByText(new RegExp(title + "$"))).toBeVisible();
        expect(source.element().compareDocumentPosition(status.element())).toBe(
          Node.DOCUMENT_POSITION_FOLLOWING,
        );
        await expect.element(screen.getByRole("link")).not.toBeInTheDocument();
      } finally {
        vi.mocked(useQuietThreadShell).mockReturnValue(null);
      }
    },
  );

  it("shows a finished failure in the marker and pane without rendering an Agent result", async () => {
    const failed: DelegationDetail = {
      ...agentDetail,
      delegation: {
        ...agentDetail.delegation,
        thread: {
          ...agentDetail.delegation.thread!,
          status: "failed",
          runCompletedAt: "2026-11-30T10:05:00.000Z",
        },
      },
    };
    await using screen = await render(
      <>
        <FollowUpMarker
          environmentId={environmentId}
          delegation={failed.delegation}
          onSelect={vi.fn()}
        />
        <AgentPane detail={failed} />
      </>,
    );
    await expect.element(screen.getByRole("button", { name: "Delegation: Failed" })).toBeVisible();
    await expect
      .element(screen.getByRole("article", { name: "Follow-up" }).getByText(/ · Failed$/))
      .toBeVisible();
    await expect.element(screen.getByRole("article", { name: "Result" })).not.toBeInTheDocument();
    expect(useThreadVisibleTurnItems).toHaveBeenLastCalledWith(null);
  });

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
      delegation: { ...detail().delegation, handlerStatus: "done" as const },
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
