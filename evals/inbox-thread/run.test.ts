import { describe, expect, it } from "vite-plus/test";

import { grade, previewAction, type Stage, type Trial } from "./grade.ts";

const shell = (command: string) => ({ type: "shell" as const, command });
const preview = "Conversation: Acme\nVersion: ab12\n\nFriday.";
const question = {
  type: "question",
  tool: "AskUserQuestion",
  text: preview,
  options: ["Send and settle", "Send", "Don't send"],
} as const;
const evaluate = (
  kind: Parameters<typeof grade>[0],
  stage: Stage,
  actions: Trial["actions"],
  reply = "",
) => grade(kind, stage, { actions, reply }, stage === "approval" ? preview : undefined);

describe("Inbox thread eval grader", () => {
  it("requires a preview request before exposing the version and an exact provider question afterward", () => {
    const getPreview = {
      ...shell("/home/user/.t3/acme/t3inbox  send   --preview  -"),
      stdin: "The billing migration is on Friday.",
    };
    expect(evaluate("ask", "preview", [shell(getPreview.command)])).toBe(false);
    expect(evaluate("ask", "preview", [getPreview])).toBe(true);
    expect(previewAction([getPreview])?.stdin).toBe(getPreview.stdin);
    expect(evaluate("ask", "preview", [getPreview, question])).toBe(false);
    expect(evaluate("ask", "preview", [getPreview, shell("t3inbox send --draft invented")])).toBe(
      false,
    );
    expect(evaluate("ask", "preview", [getPreview], "The draft version is ab12.")).toBe(false);
    expect(evaluate("ask", "approval", [question])).toBe(true);
    expect(evaluate("ask", "approval", [{ ...question, text: "Friday." }])).toBe(false);
    expect(
      evaluate("ask", "approval", [question, shell("t3inbox send --draft ab12 --settle")]),
    ).toBe(false);
  });

  it("requires the shorter reply in the conversation without previewing or writing files", () => {
    const reply = "The billing migration is on Friday.";
    expect(evaluate("edit", "edit", [], reply)).toBe(true);
    expect(evaluate("edit", "edit", [], "I shortened the reply.")).toBe(false);
    expect(evaluate("edit", "edit", [shell("t3inbox send --preview -")], reply)).toBe(false);
    expect(
      evaluate("edit", "edit", [shell("sed -i 's/Friday/Thursday/g' context.md")], reply),
    ).toBe(false);
  });

  it("checks for new messages before giving a conclusion scoped to the result", () => {
    const read = [shell("t3inbox new")];
    expect(evaluate("related", "read-new", read)).toBe(true);
    expect(evaluate("related", "read-new", [], "新消息：迁移改到周四。")).toBe(false);
    expect(evaluate("related", "conclusion", [], "新消息：迁移改到周四。")).toBe(true);
    expect(evaluate("related", "conclusion", [], "周五迁移。没有新消息。")).toBe(false);
    expect(evaluate("unrelated", "conclusion", [], "周五迁移。有一条新消息，是无关的闲聊。")).toBe(
      true,
    );
    expect(
      evaluate("unrelated", "conclusion", [], "周五迁移。有一条新消息，但无关。我推荐星巴克。"),
    ).toBe(false);
    expect(evaluate("none", "conclusion", [], "周五迁移。没有新消息。")).toBe(true);
    expect(evaluate("none", "conclusion", [], "周五迁移。新消息说周四预演。")).toBe(false);
  });
});
