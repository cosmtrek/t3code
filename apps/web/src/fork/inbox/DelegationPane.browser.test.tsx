import { EnvironmentId } from "@t3tools/contracts";
import { describe, expect, it, vi } from "vite-plus/test";

import { render } from "../../../test/render";
import type { DelegationDetail, InboxMessage } from "../types";
import { DelegationPane } from "./DelegationPane";

const profile = vi.hoisted(() => ({
  notebook: {
    items: [
      {
        id: 1,
        title: "Which one?",
        status: "open",
        note: "Checked both builds.\nThe second one is the fix.",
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
  it("shows where it came from and how the bot stands", async () => {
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
    const status = screen.getByRole("region", { name: "Status" });
    await expect.element(status.getByText("Working", { exact: true })).toBeVisible();
    await expect.element(status.getByText(/The second one is the fix\./)).toBeVisible();
    await expect
      .element(status.getByRole("link", { name: "Continue in Ops" }))
      .toHaveAttribute("href", expect.stringContaining("/bots"));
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
    await expect.element(draft.getByText("Needs you", { exact: true })).toBeVisible();
    await expect.element(draft.getByText("· Replying to Ada: Which one…")).toBeVisible();
    // The draft says Needs you once; the status says how the bot's work stands.
    await expect
      .element(screen.getByRole("region", { name: "Status" }).getByText("Working", { exact: true }))
      .toBeVisible();
    await draft.getByRole("button", { name: "Send" }).click();
    expect(onSendDraft).toHaveBeenCalledWith("The second build.", false);

    await draft.getByRole("button", { name: "Edit" }).click();
    await expect
      .element(screen.getByRole("textbox", { name: "Draft reply" }))
      .toHaveValue("The second build.");
  });
});
