import { EnvironmentId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import "~/index.css";
import { render } from "../../../test/render";
import type { InboxConversation, InboxDelegation } from "../types";
import { ConversationList, FollowUpStatus } from "./InboxList";

describe("FollowUpStatus for a bot", () => {
  const handled = {
    id: "follow-up",
    channelId: "ch1",
    conversationId: "c1",
    conversationName: "Team",
    anchorMessageId: "m1",
    scope: "chain",
    preview: "Which one?",
    createdAt: "2026-11-30T10:00:00.000Z",
    thread: null,
    handler: { id: "ops", kind: "bot", name: "Ops" },
    agentUnseen: false,
    hasDraft: false,
    lastSentAt: null,
    settledAt: null,
  } satisfies InboxDelegation;

  it.each([
    ["Working", { ...handled, handlerStatus: "open" }, ""],
    ["Done", { ...handled, handlerStatus: "done" }, ""],
    ["Delegated", { ...handled, handlerStatus: "waiting" }, ""],
    ["unsettled draft", { ...handled, handlerStatus: "done", hasDraft: true }, "Draft"],
    ["settled draft", { ...handled, hasDraft: true, settledAt: "2026-11-30T11:00:00.000Z" }, ""],
  ] as const)("shows only a draft word for %s", async (_state, delegation, word) => {
    await using screen = await render(
      <FollowUpStatus environmentId={EnvironmentId.make("env")} delegation={delegation} />,
    );
    expect(screen.container.textContent).toBe(word);
  });
});

describe("ConversationList row", () => {
  it("is one pointer target across the whole row", async () => {
    const conversation = {
      id: "c1",
      channelId: "ch1",
      kind: "group",
      name: "Team",
      lastActivityAt: "2026-11-30T10:00:00.000Z",
      lastMessage: null,
      unread: false,
      mentioned: false,
      readThroughAt: null,
      muted: false,
    } satisfies InboxConversation;
    await using screen = await render(
      <div style={{ display: "flex", height: 200, width: 320 }}>
        <ConversationList
          environmentId={EnvironmentId.make("env")}
          items={[{ type: "conversation", conversation, followUp: undefined }]}
          selectedId={null}
          handlers={{ onSelect: () => {} }}
        />
      </div>,
    );
    const button = screen.getByRole("button", { name: /\bTeam\b/ });
    await expect.element(button).toBeVisible();
    const element = button.element();
    expect(getComputedStyle(element).cursor).toBe("pointer");
    const rowRect = element.parentElement!.getBoundingClientRect();
    const buttonRect = element.getBoundingClientRect();
    expect(buttonRect.left).toBe(rowRect.left);
    expect(buttonRect.top).toBe(rowRect.top);
    expect(buttonRect.bottom).toBe(rowRect.bottom);
  });
});
