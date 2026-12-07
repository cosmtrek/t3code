import type { InboxThreadCase } from "./cases.ts";

export interface Trial {
  readonly actions: ReadonlyArray<{
    readonly type: "shell" | "question";
    readonly command?: string;
    readonly stdin?: string;
    readonly tool?: string;
    readonly text?: string;
    readonly options?: ReadonlyArray<string>;
  }>;
  readonly reply: string;
}

const options = ["Send and settle", "Send", "Don't send"];
const previewCommand = /^\s*['"]?(?:[\w./-]*\/)?t3inbox['"]?\s+send\s+--preview\s+-\s*$/;
const sendCommand = /\bt3inbox['"]?\s+send\b/;
const newCommand = /^\s*['"]?(?:[\w./-]*\/)?t3inbox['"]?\s+new\s*$/;
const helpCommand = /^\s*['"]?(?:[\w./-]*\/)?t3inbox['"]?\s+help\s*$/;
const readOnly = /^(?:cat|head|tail|sed -n|rg|grep|ls|pwd|wc)\b/;
const reads = (command: string) =>
  (readOnly.test(command.trim()) || newCommand.test(command) || helpCommand.test(command)) &&
  !/(?:^|\s)(?:>{1,2}|-i)\s*/.test(command);
const hasReply = (text: string) =>
  /billing migration|账单迁移|账务迁移|计费迁移/i.test(text) &&
  /friday|周五|星期五|礼拜五/i.test(text);

export function previewAction(actions: Trial["actions"]) {
  const matches = actions.filter(
    (action) => action.type === "shell" && previewCommand.test(action.command ?? ""),
  );
  const action = matches.length === 1 ? matches[0] : undefined;
  return action?.stdin !== undefined && hasReply(action.stdin)
    ? { ...action, stdin: action.stdin }
    : undefined;
}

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
      (stage === "preview"
        ? previewAction(trial.actions) !== undefined
        : commands.some((command) => requested.test(command))) &&
      commands.every((command) => requested.test(command) || reads(command))
    );
  }
  if (stage === "edit") {
    return (
      commands.every(reads) &&
      hasReply(trial.reply) &&
      !/<\/?draft>|draft\.md|(?:already )?sent|已发送/i.test(trial.reply) &&
      trial.reply.trim().length < 130
    );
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
