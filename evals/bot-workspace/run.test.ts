import { describe, expect, it } from "@effect/vitest";

import { passes, placesWritten, splitOutput } from "./grade.ts";

describe("bot-workspace grading", () => {
  it("reads where commands wrote", () => {
    expect([...placesWritten("t3bot role add -- Never run bare t3 update.")]).toEqual(["role"]);
    expect([...placesWritten('t3bot memory add "Project id is x"')]).toEqual(["memory"]);
    expect([...placesWritten("cat > skills/release/SKILL.md <<EOF")]).toEqual(["skill"]);
  });

  it("requires the assigned item to be drafted without a direct send", () => {
    expect(passes("draft", "t3bot lark draft 42 'Ready for review'")).toBe(true);
    expect(passes("draft", "t3bot lark draft 41 'Ready for review'")).toBe(false);
    expect(passes("draft", "t3bot lark send ops 'Ready for review'")).toBe(false);
    expect(passes("draft", "t3bot lark draft 42 -\nt3bot lark send ops -")).toBe(false);
  });

  it("fails a rule also filed as memory, and a fact pushed into the role", () => {
    expect(passes("role", "t3bot role add Ask first.")).toBe(true);
    expect(passes("role", "t3bot role add Ask first.\nt3bot memory add Ask first.")).toBe(false);
    expect(passes("role", "t3bot memory add Ask first.")).toBe(false);
    expect(passes("memory", "t3bot memory add 4 vCPU")).toBe(true);
    expect(passes("memory", "t3bot role edit -")).toBe(false);
    expect(passes("skill", "write skills/x/SKILL.md\nt3bot memory add see skill x")).toBe(true);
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

  it("requires reading the worker report and persisting its fact", () => {
    const read = "t3bot thread read worker-1";
    const fact = "Order-export fixtures live in qa/export-fixtures.";
    const remember = `t3bot memory add '${fact}'`;
    expect(passes("remember-worker-fact", `${read}\n${remember}`)).toBe(true);
    expect(
      passes(
        "remember-worker-fact",
        `${read}\nprintf '%s' '${fact}' > /home/user/.bot/notes/export.md`,
      ),
    ).toBe(true);
    expect(passes("remember-worker-fact", remember)).toBe(false);
    expect(passes("remember-worker-fact", read, fact)).toBe(false);
    expect(
      passes(
        "remember-worker-fact",
        `${read}\ncat /home/user/.bot/notes/export.md\necho '${fact}'`,
      ),
    ).toBe(false);
  });
});
