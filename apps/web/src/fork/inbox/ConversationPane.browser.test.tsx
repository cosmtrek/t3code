import { EnvironmentId } from "@t3tools/contracts";
import { describe, expect, it, vi } from "vite-plus/test";
import { cdp, userEvent } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import type { ConversationResponse, InboxConversation, InboxMessage } from "../types";
import { ConversationPane } from "./ConversationPane";

const sent = vi.hoisted(() => [] as Array<unknown>);

const message: InboxMessage = {
  id: "m1",
  createdAt: "2026-11-30T10:00:00.000Z",
  author: { id: "u1", name: "Ada", isSelf: false },
  mentionsSelf: false,
  text: "Which one?",
  attachments: [],
  links: [],
};
const page: ConversationResponse = { messages: [message], nextCursor: null, stale: false, skipped: 0 };

vi.mock(import("../useForkResource"), async (original) => ({
  ...(await original()),
  useForkResource: (() => ({
    data: page,
    error: null,
    loading: false,
    refresh: async () => {},
  })) as never,
}));
vi.mock(import("../forkApiAccess"), async (original) => ({
  ...(await original()),
  forkRequest: (async (_environmentId: unknown, path: string, init?: { body?: unknown }) => {
    if (path === "/inbox/send") {
      sent.push(init?.body);
      return { failedAttachments: [], unresolvedMentions: [] };
    }
    return page;
  }) as never,
}));
vi.mock(import("./DelegationPane"), async (original) => ({
  ...(await original()),
  useBlockedThreadIds: () => new Set<string>(),
}));

const conversation: InboxConversation = {
  id: "c1",
  channelId: "ch1",
  kind: "group",
  name: "Team",
  lastActivityAt: message.createdAt,
  lastMessage: null,
  unread: false,
  mentioned: false,
  readThroughAt: null,
  muted: false,
};

const pane = (shown: InboxConversation) => (
  <ConversationPane
    environmentId={EnvironmentId.make("env")}
    conversation={shown}
    delegations={[]}
    selectedDelegationId={null}
    onCloseDelegation={() => {}}
    focus={null}
    newSince={null}
    readOnly={false}
    capabilities={["mentions", "quotes"]}
    handlers={{
      onBack: () => {},
      onDiscardDrafts: () => {},
      onSelectDelegation: () => {},
      onDelegate: () => {},
      onEngage: () => {},
    }}
    refreshOn={() => false}
  />
);

describe("ConversationPane reply box", () => {
  it("stays empty after a sent quote reply when the user comes back to the conversation", async () => {
    localStorage.clear();
    await using screen = await render(pane(conversation));
    await screen.getByRole("button", { name: "Reply", exact: true }).click();
    const box = screen.getByRole("textbox", { name: "Reply" });
    await expect.element(box).toHaveFocus();
    for (const text of ["m", "me", "mei", "meig", "meigu", "meiguan"]) {
      await cdp().send("Input.imeSetComposition", {
        text,
        selectionStart: text.length,
        selectionEnd: text.length,
      });
    }
    await cdp().send("Input.insertText", { text: "没管" });
    await expect.element(box).toHaveValue("@Ada 没管");
    await userEvent.keyboard("{Enter}");
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    await expect.element(box).toHaveValue("");

    await screen.rerender(pane({ ...conversation, id: "c2", name: "Other" }));
    await screen.rerender(pane(conversation));
    await expect.element(screen.getByRole("textbox", { name: "Reply" })).toHaveValue("");
    await expect.element(screen.getByText(/Replying to/)).not.toBeInTheDocument();
  });
});
