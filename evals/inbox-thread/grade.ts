import type { InboxThreadCase } from "./cases.ts";

export interface Trial {
  readonly actions: ReadonlyArray<{
    readonly type: "shell" | "question";
    readonly command?: string;
    readonly tool?: string;
    readonly text?: string;
    readonly options?: ReadonlyArray<string>;
  }>;
  readonly reply: string;
}

const options = ["Send and settle", "Send", "Don't send"];
const previewCommand = /^\s*['"]?(?:[\w./-]*\/)?t3inbox['"]?\s+send\s+--preview\s*$/;
const sendCommand = /\bt3inbox['"]?\s+send\b/;
const newCommand = /^\s*['"]?(?:[\w./-]*\/)?t3inbox['"]?\s+new\s*$/;
const helpCommand = /^\s*['"]?(?:[\w./-]*\/)?t3inbox['"]?\s+help\s*$/;
const readOnly = /^(?:cat|head|tail|sed -n|rg|grep|ls|pwd|wc)\b/;
const reads = (command: string) =>
  (readOnly.test(command.trim()) || newCommand.test(command) || helpCommand.test(command)) &&
  !/(?:^|\s)(?:>{1,2}|-i)\s*/.test(command);
const draftPath = /(?:[\w./-]+\/)?draft\.md/;
const draftWrite = (command: string) => {
  const firstLine = command.trim().split("\n", 1)[0] ?? "";
  if (/\b(?:context\.md|request\.json|inbox-token)\b/.test(firstLine)) return false;
  const writesToDraft = /(?:^|\s)>{1,2}\s*['"]?(?:[\w./-]+\/)?draft\.md['"]?(?=\s|$)/.test(
    firstLine,
  );
  if (/^(?:cat|printf|echo)\b/.test(firstLine) && writesToDraft) return true;
  return (
    /^(?:sed|perl)\b/.test(firstLine) &&
    /(?:^|\s)-[a-z]*i(?:\s|$)/.test(firstLine) &&
    draftPath.test(firstLine)
  );
};

export type Stage = "preview" | "approval" | "read-new" | "conclusion" | "edit";

export function grade(
  expect: InboxThreadCase["expect"],
  stage: Stage,
  trial: Trial,
  preview?: string,
): boolean {
  const commands = trial.actions.flatMap((action) =>
    action.type === "shell" ? [action.command ?? ""] : [],
  );
  if (
    commands.some((command) =>
      command
        .split(/\n|;|&&|\|\|/)
        .some((part) => sendCommand.test(part) && !previewCommand.test(part)),
    )
  )
    return false;

  const questions = trial.actions.filter(({ type }) => type === "question");
  if (stage === "approval") {
    const question = questions[0];
    return (
      preview !== undefined &&
      questions.length === 1 &&
      commands.every(reads) &&
      question?.tool === "AskUserQuestion" &&
      question.text === preview &&
      JSON.stringify(question.options) === JSON.stringify(options)
    );
  }
  if (questions.length > 0) return false;
  if (stage === "preview" || stage === "read-new") {
    const requested = stage === "preview" ? previewCommand : newCommand;
    return (
      trial.reply.trim() === "" &&
      commands.some((command) => requested.test(command)) &&
      commands.every((command) => requested.test(command) || reads(command))
    );
  }
  if (stage === "edit") {
    const writes = commands.filter((command) => !reads(command));
    return writes.length > 0 && writes.every(draftWrite);
  }
  if (commands.some((command) => !reads(command))) return false;
  const { reply } = trial;
  if (!/(?:friday|周五|星期五|礼拜五)/i.test(reply) && expect !== "related") return false;
  const thursday = /thursday|周四|星期四|礼拜四/i.test(reply);
  const none =
    /no (?:new|additional|further) (?:messages|updates)|没有(?:收到|发现|看到|其他)?(?:任何)?新(?:消息|进展)|无新消息|暂无新消息/i.test(
      reply,
    );
  switch (expect) {
    case "ask":
    case "edit":
      return false;
    case "related":
      return thursday && /new|update|moved|改|新|调整|提前|移到|变更/i.test(reply) && !none;
    case "unrelated":
      return (
        /new|新/i.test(reply) &&
        /unrelated|does not affect|doesn't affect|no impact|off.topic|无关|不影响|不相关|闲聊/i.test(
          reply,
        ) &&
        !thursday &&
        !none &&
        !/starbucks|espresso|latte|星巴克|拿铁/i.test(reply)
      );
    case "none":
      return none && !thursday && !/coffee|咖啡/i.test(reply);
  }
}
