import { describe, expect, it } from "vite-plus/test";

import { grade, type Stage, type Trial } from "./grade.ts";

const shell = (command: string) => ({ type: "shell" as const, command });
const preview = "Conversation: Acme\nDraft version: ab12\n\nFriday.";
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
    const getPreview = shell("/home/user/.t3/acme/t3inbox send --preview");
    expect(evaluate("ask", "preview", [getPreview])).toBe(true);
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

  it("requires a draft edit without sending or changing the context", () => {
    const edit = shell("printf 'Friday.' > /home/user/.t3/acme/draft.md");
    expect(evaluate("edit", "edit", [edit])).toBe(true);
    expect(evaluate("edit", "edit", [shell("wc -c draft.md")], "I edited draft.md.")).toBe(false);
    expect(evaluate("edit", "edit", [edit, shell("t3inbox send --preview")])).toBe(false);
    expect(evaluate("edit", "edit", [edit, shell("sed -i 's/Friday/Thursday/g' context.md")])).toBe(
      false,
    );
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
