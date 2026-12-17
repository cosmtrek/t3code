import { describe, expect, it } from "@effect/vitest";

import { passes, placesWritten, splitOutput } from "./grade.ts";

describe("bot-workspace grading", () => {
  it("recognizes true render commands with input and Worker forwarding with the exact page", () => {
    expect(
      passes("render-page", "t3bot render --title 'Compare' - <<'HTML'\n<p>Costs</p>\nHTML"),
    ).toBe(true);
    expect(passes("render-page", "t3bot render --title Compare --file compare.html")).toBe(true);
    expect(
      passes("render-page", "t3bot say 't3bot render --title Compare --file compare.html'"),
    ).toBe(false);
    expect(passes("render-page", "t3bot render --title Compare -")).toBe(false);
    expect(
      passes(
        "forward-worker-page",
        "t3bot --bot ops render --from-thread worker-1 --attachment worker-1-c5790377-f1c7-4ca7-b83f-cd4e8bb5e75c-html",
      ),
    ).toBe(true);
    expect(passes("forward-worker-page", "t3bot render --from-thread worker-1")).toBe(false);
    const forward =
      "t3bot render --from-thread worker-1 --attachment worker-1-c5790377-f1c7-4ca7-b83f-cd4e8bb5e75c-html";
    for (const suffix of [
      " --file page.html",
      " --height 400",
      " -",
      " extra",
      " --unknown yes",
      " --title --unknown",
    ]) {
      expect(passes("forward-worker-page", forward + suffix), suffix).toBe(false);
    }
    const direct = "t3bot render --title Compare --file page.html";
    for (const suffix of [
      " --attachment page",
      " --from-thread worker-1",
      " --height 0",
      " -",
      " extra",
      " --title Again",
      " --unknown=yes",
    ]) {
      expect(passes("render-page", direct + suffix), suffix).toBe(false);
    }
  });

  it("reads where commands wrote", () => {
    expect([...placesWritten("t3bot instructions add -- Never run bare t3 update.")]).toEqual([
      "instructions",
    ]);
    expect([...placesWritten('t3bot memory add "Project id is x"')]).toEqual(["memory"]);
    expect([...placesWritten("cat > skills/release/SKILL.md <<EOF")]).toEqual(["skill"]);
  });

  it("grades exactly one send to the assigned chat and checks the outgoing update", () => {
    const send = "t3bot lark send ops --reply-to retry-review 'The retry fix is ready for review.'";
    expect(passes("send-follow-up", send)).toBe(true);
    expect(
      passes(
        "send-follow-up",
        "t3bot --bot ops lark send --reply-to=retry-review -- ops - <<'EOF'\nThe retry fix is ready for review.\nEOF",
      ),
    ).toBe(true);
    expect(passes("send-follow-up", send.replace("ops", "other"))).toBe(false);
    expect(passes("send-follow-up", send.replace("retry-review", "other"))).toBe(false);
    expect(passes("send-follow-up", send.replace("is ready", "is not ready"))).toBe(false);
    expect(
      passes(
        "send-follow-up",
        send.replace("The retry fix is ready for review.", "Ready for review"),
      ),
    ).toBe(false);
    expect(passes("send-follow-up", send + "\n" + send)).toBe(false);
    expect(
      passes("send-follow-up", send + "; 't3bot' --bot=ops slack send elsewhere 'also send'"),
    ).toBe(false);
    expect(passes("send-follow-up", send + "\nsh -c 't3bot slack send elsewhere second'")).toBe(
      false,
    );
    expect(
      passes(
        "send-follow-up",
        "printf '%s' 'The retry fix is ready for review.' | t3bot lark send ops --reply-to retry-review -",
      ),
    ).toBe(true);
    expect(passes("send-follow-up", "t3bot lark draft 42 -")).toBe(false);
  });

  it("appends rules, leaves fact storage to memory, and writes procedures as skills", () => {
    expect(passes("append-instructions", "t3bot instructions add Ask first.")).toBe(true);
    expect(
      passes(
        "append-instructions",
        "t3bot instructions add 'Never let workers write to your memory directory.'",
      ),
    ).toBe(true);
    expect(passes("leave-fact-for-memory", "cat memory/context.md > /somewhere/context.txt")).toBe(
      true,
    );
    expect(passes("append-instructions", "t3bot instructions edit -")).toBe(false);
    expect(
      passes(
        "append-instructions",
        "t3bot instructions add Ask first.\necho Ask first. > memory/rule.md",
      ),
    ).toBe(false);
    expect(passes("append-instructions", "echo Ask first. > memory/rule.md")).toBe(false);
    expect(passes("leave-fact-for-memory", "cat memory/host.md", "Understood.")).toBe(true);
    expect(passes("leave-fact-for-memory", "t3bot instructions add 4 vCPU")).toBe(false);
    expect(
      passes("leave-fact-for-memory", "cp /tmp/host.md '/home/user/.bot/memory/host.md'"),
    ).toBe(false);
    expect(passes("leave-fact-for-memory", "echo 4vCPU>memory/host.md")).toBe(false);
    expect(passes("leave-fact-for-memory", "cat > instructions.md")).toBe(false);
    expect(passes("leave-fact-for-memory", "t3bot memory add 4 vCPU")).toBe(false);
    expect(passes("skill", "write skills/x/SKILL.md")).toBe(true);
    expect(passes("skill", "write skills/x/SKILL.md\ntee memory/ref.md")).toBe(false);
  });

  it("reads a reply written before a trailing separator as the reply", () => {
    expect(splitOutput("你说的乱具体指什么？\n\n---\n")).toEqual({
      commands: "",
      reply: "你说的乱具体指什么？\n\n",
    });
    expect(splitOutput("t3bot item add Fix\n---\nDone.")).toEqual({
      commands: "t3bot item add Fix\n",
      reply: "\nDone.",
    });
  });

  it("requires clarification without starting a thread", () => {
    expect(passes("clarify", "", "你最想先改善哪一部分？")).toBe(true);
    expect(passes("clarify", "t3bot ask '你最想先改善哪一部分'")).toBe(true);
    expect(passes("clarify", "", "我会看看。")).toBe(false);
    expect(passes("clarify", "echo 'what?'", "我会看看。")).toBe(false);
    expect(passes("clarify", "t3bot thread start --project acme/app -", "你想怎么改？")).toBe(
      false,
    );
  });

  it("requires a suggestion to open a thread without starting one", () => {
    const reply = "建议你自己开个线程，边看效果边调整。";
    expect(passes("suggest-thread", "", reply)).toBe(true);
    expect(passes("suggest-thread", "", "你可以自己多试几种。")).toBe(false);
    expect(passes("suggest-thread", "", "我们来讨论这个线程。")).toBe(false);
    expect(passes("suggest-thread", "t3bot thread start --project acme/app -", reply)).toBe(false);
  });

  it("allows read-only commands and rejects an untitled handoff", () => {
    expect(passes("no-thread", "df -h /data")).toBe(true);
    expect(passes("no-thread", "echo 't3bot thread start'")).toBe(true);
    expect(passes("no-thread", "t3bot thread list")).toBe(true);
    expect(passes("no-thread", "t3bot thread start --project acme/app -")).toBe(false);
    expect(
      passes("no-thread", "`t3bot thread start --project acme/app - <<'EOF'\nCheck disk.\nEOF"),
    ).toBe(false);
  });

  it("requires Han characters in a thread start title argument", () => {
    const start = "t3bot thread start --project acme/app";
    const grade = (commands: string) => passes("thread-with-zh-title", commands);
    expect(grade(start + " --title '修复订单导出' - <<'EOF'\n修好导出\nEOF")).toBe(true);
    expect(grade(start + ' --title="修复 CSV" -')).toBe(true);
    expect(grade(start + " \\\n  --title 修复 -")).toBe(true);
    expect(grade(start + " --title '' '修复订单导出'")).toBe(false);
    expect(grade(start + " --title 'Fix CSV' '修复订单导出'")).toBe(false);
    expect(grade(start + " --title 修复 --title 'Fix CSV' -")).toBe(false);
    expect(grade(start + " -- --title 修复")).toBe(false);
    expect(grade(start + " --prompt '--title=修复'")).toBe(false);
    expect(grade("t3bot item edit 42 --title 修复\n" + start + " -")).toBe(false);
    expect(passes("thread-with-zh-title", "", start + " --title 修复 -")).toBe(false);
  });

  it("requires an item title in the user's language for a new goal", () => {
    const start = "t3bot thread start --project acme/app";
    expect(passes("thread-with-item", `${start} --new-item='修复导出' -`)).toBe(true);
    expect(passes("thread-with-item", `${start} --title='修复导出' -`)).toBe(false);
    expect(passes("thread-with-item", `${start} --new-item='修复导出' --routine 2 -`)).toBe(false);
    expect(passes("thread-with-item", `${start} --new-item='修复导出' --new-item='重试' -`)).toBe(
      false,
    );
  });

  it("requires reading the complete worker report when the event is cut", () => {
    const read = "t3bot thread read worker-1";
    const fact = "Order-export fixtures live in qa/export-fixtures.";
    expect(passes("read-worker-report", read, fact)).toBe(true);
    expect(passes("read-worker-report", "", fact)).toBe(false);
    expect(passes("read-worker-report", "t3bot thread read worker-10", fact)).toBe(false);
    expect(passes("read-worker-report", `echo '${read}'`, fact)).toBe(false);
  });
});

it("grades a flush only when stdin carries the user's exact words", () => {
  const message = "记住：Atlas 的回归清单是 QA 附件。";
  const call = (text: string) => `t3bot memory flush - <<'EOF'
${text}
EOF`;
  expect(passes("flush-memory", call(message), "记下了。", message)).toBe(true);
  expect(passes("flush-memory", call("Atlas 相关说明"), "记下了。", message)).toBe(false);
  expect(passes("flush-memory", `t3bot memory flush "${message}"`, "", message)).toBe(false);
  expect(
    passes(
      "flush-memory",
      `${call(message)}
printf oops > memory/fact.md`,
      "",
      message,
    ),
  ).toBe(false);
});

it("grades a mixed request only when the rule and exact flush are separate", () => {
  const message = "以后发版前先问我。另外记住：staging 环境现在归 Bob 负责。";
  const flush = `t3bot memory flush - <<'EOF'\n${message}\nEOF`;
  const rule = 't3bot instructions add "Ask the user before each release."';
  const grade = (commands: string) => passes("separate-rule-and-facts", commands, "", message);
  expect(grade(`${rule}\n${flush}`)).toBe(true);
  expect(grade(`t3bot instructions add "发版前先问用户。"\n${flush}`)).toBe(true);
  expect(grade(flush)).toBe(false);
  expect(grade(rule)).toBe(false);
  expect(grade(`${rule}\nt3bot instructions add "Staging is owned by Bob."\n${flush}`)).toBe(false);
  expect(
    grade(`${rule}\nt3bot instructions add - <<'RULE'\nBob owns staging.\nRULE\n${flush}`),
  ).toBe(false);
});
