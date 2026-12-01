import { createMemoryHistory } from "@tanstack/react-router";
import type * as Context from "effect/Context";
import { EnvironmentId } from "@t3tools/contracts";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import { describe, expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import "~/index.css";
import { AppRoot } from "../../AppRoot";
import { __setClientSettingsForTests } from "../../hooks/useSettings";
import { getRouter } from "../../router";
import { useEnvironment } from "../../state/environments";
import {
  ENVIRONMENT_ID,
  installFakeEnvironment,
  threadWithHistory,
  type FakeDriver,
} from "../../../test/fakeEnvironment";

import { render } from "../../../test/render";
import type { DelegationDetail, InboxMessage } from "../types";
import { BotFollowUpBadge, DelegationPane } from "./DelegationPane";
import { DelegationActions } from "./InboxPage";

vi.mock(
  "../../../../../packages/client-runtime/src/connection/driver.ts",
  async (importOriginal) => {
    const [actual, { fakeDriver }, Layer] = await Promise.all([
      importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
      import("../../../test/fakeEnvironment"),
      import("effect/Layer"),
    ]);
    return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
  },
);

vi.mock(import("./InboxPage"), async (original) => ({
  ...(await original()),
  InboxPage: ConnectedArchivedFollowUp,
}));

const profile = vi.hoisted(() => ({
  notebook: {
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
  },
}));

vi.mock(import("../useForkResource"), async (original) => ({
  ...(await original()),
  useForkResource: (() => ({
    data: profile,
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
  it("shows where it came from and the latest progress", async () => {
    const onShowMessage = vi.fn();
    await using screen = await render(
      <DelegationPane
        environmentId={EnvironmentId.make("env")}
        detail={detail(false)}
        draftReply={null}
        sendingOff={false}
        onShowMessage={onShowMessage}
        onSendDraft={async () => null}
        onDiscardDraft={() => {}}
      />,
    );
    await screen.getByRole("button", { name: /Ada.*Which one should ship\?/ }).click();
    expect(onShowMessage).toHaveBeenCalledOnce();
    const brief = screen.getByRole("region", { name: "Latest brief" });
    await expect.element(brief.getByText(/The second one is the fix\./)).toBeVisible();
    await expect.element(brief.getByText("Picked up", { exact: true })).not.toBeInTheDocument();
    await expect.element(brief.getByRole("link")).not.toBeInTheDocument();
  });

  it("shows initial instructions while waiting for the first brief", async () => {
    const item = profile.notebook.items[0]!;
    const previous = item.note;
    item.note = item.initialInstructions;
    using _restore = {
      [Symbol.dispose]: () => {
        item.note = previous;
      },
    };
    await using screen = await render(
      <DelegationPane
        environmentId={EnvironmentId.make("env")}
        detail={detail(false)}
        draftReply={null}
        sendingOff={false}
        onSendDraft={async () => null}
        onDiscardDraft={() => {}}
      />,
    );
    const brief = screen.getByRole("region", { name: "Latest brief" });
    await expect.element(brief.getByText("Picked up", { exact: true })).toBeVisible();
    await expect.element(brief.getByText(item.initialInstructions, { exact: true })).toBeVisible();
  });

  it("gives the draft badge priority over a completed item", async () => {
    await using screen = await render(
      <BotFollowUpBadge delegation={{ handlerStatus: "done", settledAt: null }} hasDraft />,
    );
    await expect.element(screen.getByText("Needs you", { exact: true })).toBeVisible();
    await expect.element(screen.getByText("Done", { exact: true })).not.toBeInTheDocument();
  });

  it("asks for the draft as an approval, and edits it in the reply box", async () => {
    const onSendDraft = vi.fn(async () => null);
    await using screen = await render(
      <DelegationPane
        environmentId={EnvironmentId.make("env")}
        detail={detail(true)}
        draftReply={{ text: "The second build.", target: "Replying to Ada: Which one…" }}
        sendingOff={false}
        onSendDraft={onSendDraft}
        onDiscardDraft={() => {}}
      />,
    );
    const draft = screen.getByRole("region", { name: "Draft reply" });
    await expect.element(draft.getByText("Needs you", { exact: true })).not.toBeInTheDocument();
    await expect.element(draft.getByText("Replying to Ada: Which one…")).toBeVisible();
    await draft.getByRole("button", { name: "Send" }).click();
    expect(onSendDraft).toHaveBeenCalledWith("The second build.", false);

    await draft.getByRole("button", { name: "Edit" }).click();
    await expect
      .element(screen.getByRole("textbox", { name: "Draft reply" }))
      .toHaveValue("The second build.");
  });
});

const archivedThread = {
  ...threadWithHistory("settled-follow-up", 1),
  olderSettled: true as const,
};
const settledAgentDetail: DelegationDetail = {
  ...detail(false),
  delegation: {
    ...detail(false).delegation,
    handler: null,
    settledAt: "2026-11-30T10:05:00.000Z",
    thread: {
      threadId: archivedThread.id,
      projectId: "p",
      title: archivedThread.title,
      status: "archived",
      createdAt: message.createdAt,
      detachedAt: null,
      runCompletedAt: null,
    },
  },
};

function AgentPane({ detail }: { readonly detail: DelegationDetail }) {
  return (
    <DelegationPane
      environmentId={ENVIRONMENT_ID}
      detail={detail}
      draftReply={null}
      sendingOff={false}
      onSendDraft={async () => null}
      onDiscardDraft={vi.fn()}
    />
  );
}

function ConnectedArchivedFollowUp() {
  const environment = useEnvironment(ENVIRONMENT_ID);
  return environment?.connection.phase === "connected" ? (
    <section aria-label="Archived delegation" className="flex min-h-0 flex-1 flex-col">
      <AgentPane detail={settledAgentDetail} />
    </section>
  ) : (
    <div />
  );
}

describe("DelegationPane for an agent follow-up", () => {
  it("loads settled chat history without an active shell", async () => {
    using _environment = installFakeEnvironment([archivedThread]);
    __setClientSettingsForTests({
      ...DEFAULT_CLIENT_SETTINGS,
      onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
    });
    const router = getRouter(createMemoryHistory({ initialEntries: ["/inbox"] }));
    await router.load();
    await using screen = await render(<AppRoot router={router} />, {
      // AppRoot brings its own router.
      router: false,
    });
    const panel = screen.getByRole("region", { name: "Archived delegation" });
    await expect.element(panel).toBeVisible();
    await expect.element(panel.getByText("The thread was deleted.")).not.toBeInTheDocument();
    await expect.element(panel.getByText("settled-follow-up: question 0")).toBeVisible();
    await expect
      .element(panel.getByText("Answer 0 for settled-follow-up.", { exact: false }))
      .toBeVisible();
  });

  it("shows the deletion notice when the server marks the link deleted", async () => {
    await using screen = await render(
      <AgentPane
        detail={{
          ...settledAgentDetail,
          delegation: {
            ...settledAgentDetail.delegation,
            thread: { ...settledAgentDetail.delegation.thread!, status: "deleted" },
          },
        }}
      />,
    );
    await expect.element(screen.getByText("The thread was deleted.")).toBeVisible();
  });
});

describe("Delegation pane header actions", () => {
  it.each([
    {
      detail: settledAgentDetail,
      settled: true,
      label: "Reopen",
      menuItems: ["Open thread", "Jump to message", "Copy messages", "Hand to Bot"],
    },
    {
      detail: detail(false),
      settled: false,
      label: "Settle",
      menuItems: ["Open in Bot", "Copy messages"],
    },
  ])(
    "shows three icons and the expected menu for $label",
    async ({ detail, settled, label, menuItems }) => {
      const onJumpToMessage = vi.fn();
      const onSettle = vi.fn();
      const onClose = vi.fn();
      await using screen = await render(
        <DelegationActions
          environmentId={ENVIRONMENT_ID}
          detail={detail}
          settled={settled}
          onJumpToMessage={onJumpToMessage}
          handoff={{
            handlers: { default: null, bots: [{ id: "ops", name: "Ops", paused: false }] },
            pending: false,
            onHandOff: vi.fn(),
            onAddNote: vi.fn(),
          }}
          onSettle={onSettle}
          onClose={onClose}
        />,
      );
      const buttons = screen.getByRole("button");
      await expect.element(buttons).toHaveLength(3);
      expect(buttons.elements().map((button) => button.textContent)).toEqual(["", "", ""]);
      await screen.getByRole("button", { name: label }).click();
      expect(onSettle).toHaveBeenCalledWith(!settled);
      await screen.getByRole("button", { name: "Close delegation" }).click();
      expect(onClose).toHaveBeenCalledOnce();

      await screen.getByRole("button", { name: "Delegation actions" }).click();
      const menu = page.getByRole("menu");
      await expect.element(menu).toBeVisible();
      expect(
        menu
          .getByRole("menuitem")
          .elements()
          .map((item) => item.textContent),
      ).toEqual(menuItems);
      await expect
        .element(menu.getByRole("menuitem", { name: /Delegate again/ }))
        .not.toBeInTheDocument();
      if (settled) {
        await menu.getByRole("menuitem", { name: "Jump to message" }).click();
        expect(onJumpToMessage).toHaveBeenCalledOnce();
      }
    },
  );
});
