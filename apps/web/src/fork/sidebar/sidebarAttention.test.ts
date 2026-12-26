import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it } from "vite-plus/test";

import type { InboxConversation } from "../types";
import {
  attentionItems,
  channelIssueReason,
  channelIssues,
  erroredInboxChannels,
  type AttentionInbox,
} from "./sidebarAttention";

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

  it("ranks open follow-ups waiting on approval or input ahead of unread DMs and ignores working follow-ups", () => {
    const dm = conversation("dm", 5, { kind: "dm", unread: true });
    const approvalGroup = conversation("approval-group", 1, {});
    const inputGroup = conversation("input-group", 2, {});
    const workingGroup = conversation("working-group", 3, {});
    const items = attentionItems(
      [
        {
          environmentId: ENV,
          channels: [
            {
              id: "ch",
              attention: {
                conversations: [dm],
                followUps: [
                  {
                    delegationId: "d1",
                    conversationId: "approval-group",
                    threadId: null,
                    awaitingApproval: true,
                  },
                  { delegationId: "d2", conversationId: "input-group", threadId: "t-input" },
                  { delegationId: "d3", conversationId: "working-group", threadId: "t-working" },
                ],
                followUpConversations: [approvalGroup, inputGroup, workingGroup],
              },
            },
          ],
        },
      ],
      new Map([
        [`${ENV}:t-input`, "input"],
        [`${ENV}:t-working`, "working"],
      ]),
    );
    expect(ids(items)).toEqual(["input-group", "approval-group", "dm"]);
    expect(items.map((item) => item.followUpState)).toEqual(["input", "approval", null]);
  });
});

describe("erroredInboxChannels", () => {
  it("collects offline and errored channels while ignoring healthy online channels", () => {
    expect(
      erroredInboxChannels([
        {
          environmentId: ENV,
          channels: [
            { id: "ok", name: "Feishu", status: "online", error: null, attention: null },
            {
              id: "down",
              name: "Slack",
              status: "unreachable",
              error: "connection refused",
              attention: null,
            },
          ],
        },
      ]),
    ).toEqual([
      {
        environmentId: ENV,
        channelId: "down",
        name: "Slack",
        status: "unreachable",
        error: "connection refused",
      },
    ]);
  });
});

describe("channelIssues", () => {
  it("surfaces offline, errored, and timed-out channels", () => {
    const issues = channelIssues([
      {
        environmentId: ENV,
        channels: [
          {
            id: "ok",
            name: "Healthy",
            status: "online",
            error: null,
            attention: { conversations: [] },
          },
          { id: "offline", name: "Feishu", status: "unreachable", error: null, attention: null },
          { id: "err", name: "Slack", status: "online", error: "Rate limited", attention: null },
          { id: "slow", name: "Slow", status: "online", error: null, attention: null },
        ],
      },
    ]);
    expect(issues.map((issue) => [issue.name, channelIssueReason(issue)])).toEqual([
      ["Feishu", "Adapter unreachable"],
      ["Slack", "Rate limited"],
      ["Slow", "Timed out loading messages"],
    ]);
  });
});
