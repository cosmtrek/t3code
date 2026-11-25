import { EnvironmentId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import type { InboxConversation } from "../types";
import { attentionItems, type AttentionInbox } from "./sidebarAttention";

const ENV = EnvironmentId.make("env");

const conversation = (id: string, minute: number, extra: Partial<InboxConversation>) =>
  ({
    id,
    kind: "group",
    unread: false,
    mentioned: false,
    lastActivityAt: `2026-11-27T10:${String(minute).padStart(2, "0")}:00Z`,
    ...extra,
  }) as InboxConversation;

const inbox = (conversations: ReadonlyArray<InboxConversation>): AttentionInbox => ({
  environmentId: ENV,
  channels: [{ id: "ch", attention: { conversations } }],
});

const ids = (items: ReturnType<typeof attentionItems>) => items.map((item) => item.conversation.id);

describe("attentionItems", () => {
  it("orders unread DMs before mentions, newest first within each group", () => {
    expect(
      ids(
        attentionItems([
          inbox([
            conversation("mention-old", 1, { mentioned: true }),
            conversation("dm", 2, { kind: "dm", unread: true }),
            conversation("mention-new", 3, { mentioned: true }),
            conversation("muted", 4, { kind: "dm", unread: true, muted: true }),
            conversation("quiet", 5, {}),
          ]),
        ]),
      ),
    ).toEqual(["dm", "mention-new", "mention-old"]);
  });

  it("skips a channel whose listing is not read yet", () => {
    expect(
      attentionItems([{ environmentId: ENV, channels: [{ id: "ch", attention: null }] }]),
    ).toEqual([]);
  });
});
