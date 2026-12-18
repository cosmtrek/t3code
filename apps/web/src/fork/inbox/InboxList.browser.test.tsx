import { describe, expect, it } from "vite-plus/test";

import "~/index.css";
import { render } from "../../../test/render";
import type { InboxConversation } from "../types";
import { ConversationList } from "./InboxList";

const baseConversation: InboxConversation = {
  id: "c1",
  channelId: "ch1",
  kind: "group",
  name: "Team",
  lastActivityAt: "2026-11-30T10:00:00.000Z",
  lastMessage: {
    id: "m1",
    createdAt: "2026-11-30T10:00:00.000Z",
    author: { id: "u1", name: "Ada", isSelf: false },
    preview: "Latest update",
  },
  unread: false,
  mentioned: false,
  readThroughAt: null,
  muted: false,
};

describe("ConversationList row", () => {
  it("is one pointer target across the whole row", async () => {
    await using screen = await render(
      <div style={{ display: "flex", height: 200, width: 320 }}>
        <ConversationList
          items={[{ type: "conversation", conversation: baseConversation }]}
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

  it("renders neutral avatars, [Draft] previews, and preserves timestamps for muted unread rows", async () => {
    const dm: InboxConversation = {
      ...baseConversation,
      id: "dm1",
      kind: "dm",
      name: "Jordan Lee",
    };
    const mutedGroup: InboxConversation = {
      ...baseConversation,
      id: "g1",
      kind: "group",
      name: "Platform",
      muted: true,
      unread: true,
      unreadCount: 4,
    };
    const topicGroup: InboxConversation = {
      ...baseConversation,
      id: "t1",
      kind: "topic_group",
      name: "Releases",
    };
    const drafts = new Map([["dm1", "Will check before sync"]]);
    await using screen = await render(
      <div style={{ display: "flex", height: 320, width: 320 }}>
        <ConversationList
          items={[
            { type: "conversation", conversation: dm },
            { type: "conversation", conversation: mutedGroup },
            { type: "conversation", conversation: topicGroup },
          ]}
          selectedId={null}
          drafts={drafts}
          handlers={{ onSelect: () => {} }}
        />
      </div>,
    );

    const dmRow = screen.getByRole("button", { name: /\bJordan Lee\b/ });
    await expect.element(dmRow).toBeVisible();
    await expect.element(dmRow.getByText("[Draft]", { exact: false })).toBeVisible();
    await expect.element(dmRow.getByText("Will check before sync", { exact: false })).toBeVisible();
    expect(dmRow.element().textContent).toContain("J");

    const mutedRow = screen.getByRole("button", { name: /\bPlatform\b/ });
    await expect.element(mutedRow).toBeVisible();
    expect(mutedRow.element().querySelector('[aria-label="Muted"]')).toBeInTheDocument();
    expect(mutedRow.element().querySelector('[aria-label="4 unread"]')).toBeInTheDocument();
    // Timestamp stays visible on line 1 instead of being replaced by a muted dot.
    expect(mutedRow.element().querySelector('[aria-label="Muted, unread"]')).toBeNull();
    expect(mutedRow.element().querySelector(".tabular-nums")).not.toBeNull();

    const topicRow = screen.getByRole("button", { name: /\bReleases\b/ });
    await expect.element(topicRow).toBeVisible();
  });
});
