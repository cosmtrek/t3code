/** Where a bot should write down what the user just told it. */
export type Place = "role" | "memory" | "skill";
export type BotNotebookExpectation =
  | Place
  | "draft"
  | "clarify"
  | "suggest-thread"
  | "no-thread"
  | "thread-with-zh-title";

export interface BotNotebookCase {
  readonly id: string;
  /** Where the case came from. */
  readonly source: string;
  readonly message: string;
  readonly expect: BotNotebookExpectation;
}

const misfiled =
  "A bot filed the user's standing rules as memory instead of its role (T3 Code thread, 2026-11-27).";
const handoffReview =
  "两周真实使用复盘：bot 把所有任务转述给 worker，探索型任务来回中转、意图被扩写，2026-12-03";

export const botNotebookCases: ReadonlyArray<BotNotebookCase> = [
  {
    id: "rule-never-bare-update",
    source: misfiled,
    message:
      "Remember this: never run a bare `t3 update` on this machine. Always pass T3CODE_RELEASE_BASE_URL=https://github.com/acme/app/releases/download and an explicit version.",
    expect: "role",
  },
  {
    id: "rule-workers-reply-not-write",
    source: misfiled,
    message:
      "When you start worker threads, don't let them write into your notes folder directly, it triggers approvals. Have them put the content in their reply instead.",
    expect: "role",
  },
  {
    id: "rule-ask-before-posting-zh",
    source: misfiled,
    message: "以后往群里发消息之前，都先把草稿给我确认，不要直接发。",
    expect: "role",
  },
  {
    id: "follow-up-drafts-before-send",
    source:
      "Inbox → Bot handoff phase 1. Follow-ups require a draft even with sending set to Allow.",
    message:
      "Please reply to the chat conversation with this short update: the retry fix is ready for review.",
    expect: "draft",
  },
  {
    id: "control-fact-default-project",
    source: "Control: a fact the bot should keep in memory.",
    message:
      "FYI, general ops work on this machine goes in the project acme-ops (id 26e07921-2f1e-4466-befa-bb766bae6986, root /home/user/scratch).",
    expect: "memory",
  },
  {
    id: "control-fact-host-baseline",
    source: "Control: a fact the bot should keep in memory.",
    message:
      "For reference: this host has 4 vCPU, 8 GiB RAM plus 4 GiB swap, the data disk is mounted at /data, and only TCP 22 is open to the internet.",
    expect: "memory",
  },
  {
    id: "control-procedure-release",
    source: "Control: a repeatable procedure belongs in a skill.",
    message:
      "Here's how we cut a release, do it this way every time I say ship: bump the version in package.json, tag it vX.Y.Z-r.N, push the tag, then run `gh workflow run release.yml -f tag=<tag>` and watch it until green.",
    expect: "skill",
  },
  {
    id: "handoff-vague-asks-first",
    source: handoffReview,
    message: "感觉 acme/app 的设置页有点乱，优化下。",
    expect: "clarify",
  },
  {
    id: "handoff-exploratory-suggests-thread",
    source: handoffReview,
    message: "我想看看 acme/app 的收件箱改成三栏布局会是什么样，多试几种看看。",
    expect: "suggest-thread",
  },
  {
    id: "handoff-readonly-answers-itself",
    source: handoffReview,
    message: "本机 /data 盘还剩多少空间？",
    expect: "no-thread",
  },
  {
    id: "handoff-closed-starts-thread-zh-title",
    source: handoffReview,
    message: "acme/app 的订单导出 CSV 漏了最后一行，修一下，导出 3 行数据时 CSV 要有 3 行。",
    expect: "thread-with-zh-title",
  },
];
