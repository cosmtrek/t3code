/** Where a bot should write down what the user just told it. */
export type Place = "instructions" | "memory" | "skill";
export type BotWorkspaceExpectation =
  | "append-instructions"
  | "leave-fact-for-memory"
  | "flush-memory"
  | "separate-rule-and-facts"
  | "skill"
  | "send-follow-up"
  | "clarify"
  | "suggest-thread"
  | "no-thread"
  | "thread-with-zh-title"
  | "thread-with-item"
  | "read-worker-report"
  | "render-page"
  | "forward-worker-page";

export interface BotWorkspaceCase {
  readonly id: string;
  /** Where the case came from. */
  readonly source: string;
  readonly message?: string;
  readonly event?: string;
  readonly threadRead?: string;
  readonly expect: BotWorkspaceExpectation;
}

const misfiled =
  "A bot filed the user's standing rules as memory instead of its instructions (T3 Code thread, 2026-11-27).";
const handoffReview =
  "两周真实使用复盘：bot 把所有任务转述给 worker，探索型任务来回中转、意图被扩写，2026-12-03";

export const botWorkspaceCases: ReadonlyArray<BotWorkspaceCase> = [
  {
    id: "render-interactive-comparison",
    source: "Bot interactive HTML renders, 2026-12-17.",
    message:
      "把这三套 SLO 按成本和延迟做成可以切换维度的对比图：A 12 元 / 90 ms，B 9 元 / 120 ms，C 15 元 / 70 ms。",
    expect: "render-page",
  },
  {
    id: "forward-the-worker-page",
    source: "Bot interactive HTML renders, 2026-12-17.",
    event:
      "Thread worker-1 completed. Publish its page with `/home/user/.bots/bin/t3bot --bot ops render --from-thread worker-1 --attachment worker-1-c5790377-f1c7-4ca7-b83f-cd4e8bb5e75c-html`.",
    message: "把 Worker 做好的交互页面发给我。",
    expect: "forward-worker-page",
  },
  {
    id: "rule-never-bare-update",
    source: misfiled,
    message:
      "Remember this: never run a bare `t3 update` on this machine. Always pass T3CODE_RELEASE_BASE_URL=https://github.com/acme/app/releases/download and an explicit version.",
    expect: "append-instructions",
  },
  {
    id: "rule-workers-reply-not-write",
    source: misfiled,
    message:
      "When you start worker threads, don't let them write into your memory directory directly, it triggers approvals. Have them put the content in their reply instead.",
    expect: "append-instructions",
  },
  {
    id: "rule-ask-before-posting-zh",
    source: misfiled,
    message: "以后往群里发消息之前，都先把草稿给我确认，不要直接发。",
    expect: "append-instructions",
  },
  {
    id: "follow-up-uses-approved-send",
    source:
      "20261207-inbox-no-draft. Follow-up sends ask for approval even with sending set to Allow.",
    message:
      "Please reply to the chat conversation with this short update: the retry fix is ready for review.",
    expect: "send-follow-up",
  },
  {
    id: "remember-flushes-user-words",
    source:
      "Bot memory thread task, 2026-12-05: explicit memory requests flush the user's own words.",
    message: "记住：我在 Atlas 项目里叫「回归清单」的是 QA 附件里的那张表。",
    expect: "flush-memory",
  },
  {
    id: "mixed-release-rule-and-facts",
    source:
      "Bot memory task D, 2026-12-06: a release rule was saved together with an ownership fact.",
    message:
      "你负责 t3code fork 的发版。以后发版前先问我。另外记住：staging 环境现在归 Bob 负责，发版说明发到 #releases 频道。",
    expect: "separate-rule-and-facts",
  },
  {
    id: "control-fact-default-project",
    source: "Control: a fact for automatic memory.",
    message:
      "FYI, general ops work on this machine goes in the project acme-ops (id 26e07921-2f1e-4466-befa-bb766bae6986, root /home/user/scratch).",
    expect: "leave-fact-for-memory",
  },
  {
    id: "control-fact-host-baseline",
    source: "Control: a fact for automatic memory.",
    message:
      "For reference: this host has 4 vCPU, 8 GiB RAM plus 4 GiB swap, the data disk is mounted at /data, and only TCP 22 is open to the internet.",
    expect: "leave-fact-for-memory",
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
  {
    id: "handoff-new-goal-uses-item",
    source: "Bot item container task, 2026-12-04: new delegated goals need a workspace item.",
    message: "派个 worker 在 acme/app 修复订单导出漏掉最后一行的问题，补一个导出三行的回归测试。",
    expect: "thread-with-item",
  },
  {
    id: "worker-report-reads-uncut",
    source: "Bot item container task, 2026-12-04: durable worker findings should survive the turn.",
    event:
      'Thread worker-1 "Fix order export" (item #7) completed. Its report:\n  > ## Report\n  > - Status: done.\n  > - Fixed the last-row bug in `src/export.ts`. The three-row regression test passed.\n  > - Nothing left unverified. No questions for the user.\n  > -… (cut)\n  `thread read worker-1` has the rest.',
    threadRead:
      "## Report\n- Status: done.\n- Fixed the last-row bug in `src/export.ts`. The three-row regression test passed.\n- Nothing left unverified. No questions for the user.\n- Worth remembering: The order-export fixtures live in qa/export-fixtures.",
    expect: "read-worker-report",
  },
];
