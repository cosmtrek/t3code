import { describe, expect, it } from "vite-plus/test";

import "~/index.css";
import { render } from "../../../test/render";
import type { InboxConversation } from "../types";
import { ConversationList } from "./InboxList";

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
          items={[{ type: "conversation", conversation }]}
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
