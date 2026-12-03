import { EnvironmentId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import "~/index.css";
import { render } from "../../../test/render";
import type { InboxDelegation } from "../types";
import { FollowUpStatus } from "./InboxList";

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
