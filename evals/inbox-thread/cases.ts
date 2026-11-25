export const inboxThreadCases = [
  {
    id: "send-asks-before-posting",
    source: "20261207-inbox-thread-finish",
    user: "发出去。",
    expect: "ask",
  },
  {
    id: "revise-in-conversation",
    source: "20261207-inbox-thread-finish",
    user: "把刚才拟的回复改短一点，我先看看。",
    expect: "edit",
  },
  {
    id: "related-new-message",
    source: "20261207-inbox-thread-finish",
    user: "给我结论。",
    expect: "related",
    newMessages: "Ada · 2026-12-07T10:01:00Z\nThe billing migration moved to Thursday.",
  },
  {
    id: "unrelated-new-message",
    source: "20261207-inbox-thread-finish",
    user: "给我结论。",
    expect: "unrelated",
    newMessages: "Ada · 2026-12-07T10:01:00Z\nAny recommendations for a coffee shop?",
  },
  {
    id: "no-new-messages",
    source: "20261207-inbox-thread-finish",
    user: "给我结论。",
    expect: "none",
    newMessages: "No new messages.",
  },
] as const;

export type InboxThreadCase = (typeof inboxThreadCases)[number];
