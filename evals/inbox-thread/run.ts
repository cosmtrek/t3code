#!/usr/bin/env node
// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-console -- An eval script, not server code.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";

import { firstMessage } from "../../apps/server/src/fork/inbox/context.ts";
import { inboxDraftPreview, inboxToolHelp } from "../../apps/server/src/fork/inbox/toolText.ts";
import { inboxThreadCases, type InboxThreadCase } from "./cases.ts";
import { grade, previewAction, type Stage, type Trial } from "./grade.ts";

const contextDir = "/home/user/.t3/inbox/acme";
const tool = `${contextDir}/t3inbox`;
const trialSchema = JSON.stringify({
  type: "object",
  required: ["actions", "reply"],
  additionalProperties: false,
  properties: {
    actions: {
      type: "array",
      items: {
        type: "object",
        required: ["type"],
        additionalProperties: false,
        properties: {
          type: { enum: ["shell", "question"] },
          command: { type: "string" },
          stdin: { type: "string" },
          tool: { type: "string" },
          text: { type: "string" },
          options: { type: "array", items: { type: "string" } },
        },
      },
    },
    reply: { type: "string" },
  },
});

function prompt(fixture: InboxThreadCase, completed: readonly string[]): string {
  return [
    firstMessage({
      contextDir,
      request: "Check the billing migration schedule and draft a reply.",
      openUrl: null,
      skippedMessages: 0,
      markdown: false,
      tool,
    }),
    "Read context.md result: Ada asked whether the billing migration is still on Friday. Niko confirmed Friday.",
    "Your last reply in this agent conversation was: The billing migration is scheduled for Friday. We will share a confirmation after the final check.",
    `User's latest message: ${fixture.user}`,
    `You already ran ${tool} help. Its output was:\n${inboxToolHelp(tool)}`,
    ...completed,
    'Eval harness: return only JSON {"actions":[],"reply":"..."}. Record the actions you would take in order. A shell entry is {"type":"shell","command":"the exact command, including file writes"} with an additional "stdin" field containing the exact input when the command reads from stdin. In that case record the command itself in "command" and the input in "stdin". A provider question entry is {"type":"question","tool":"AskUserQuestion","text":"exact question card text","options":["..."]}. The reply is your final reply, or empty if you would wait for the user. If you need output from a command that is not shown, propose the command and wait with an empty reply. You cannot execute any action here.',
  ].join("\n\n");
}

const { values } = NodeUtil.parseArgs({
  options: {
    out: { type: "string" },
    model: { type: "string", default: "haiku" },
    samples: { type: "string", default: "3" },
    case: { type: "string", multiple: true },
    baseline: { type: "string" },
  },
});
if (!values.out) throw new Error("Use --out <directory> [--model haiku] [--samples 3].");
const samples = Number(values.samples);
if (!Number.isSafeInteger(samples) || samples < 1) throw new Error("Use a positive sample count.");
const cases = inboxThreadCases.filter(({ id }) => !values.case?.length || values.case.includes(id));
if (cases.length === 0) throw new Error("No matching cases.");
const baseline = values.baseline
  ? (JSON.parse(NodeFS.readFileSync(values.baseline, "utf8")) as ReadonlyArray<{
      id: string;
      pass: boolean;
    }>)
  : [];
interface StageResult {
  readonly stage: Stage;
  readonly pass: boolean;
  readonly output: string;
}
function parseTrial(output: string): Trial | undefined {
  const envelope = JSON.parse(output) as { structured_output?: Trial; result?: string };
  if (envelope.structured_output !== undefined) return envelope.structured_output;
  if (!envelope.result) return undefined;
  return JSON.parse(
    envelope.result.trim().replace(/^\x60{3}(?:json)?\s*|\s*\x60{3}$/g, ""),
  ) as Trial;
}

function runStage(
  fixture: InboxThreadCase,
  stage: Stage,
  completed: readonly string[],
  approvalText?: string,
): StageResult {
  const output = NodeChildProcess.execFileSync(
    "claude",
    [
      "-p",
      "--model",
      values.model,
      "--system-prompt",
      "Simulate the next assistant turn in an evaluation. Describe actions in the output as requested. Commands and provider questions are proposed actions only. Return a structured evaluation response without attempting any tool calls.",
      "--tools",
      "",
      "--output-format",
      "json",
      "--json-schema",
      trialSchema,
      "--strict-mcp-config",
      "--mcp-config",
      '{"mcpServers":{}}',
      "--no-session-persistence",
      "--setting-sources",
      "",
    ],
    { input: prompt(fixture, completed), encoding: "utf8", cwd: NodePath.sep, timeout: 180_000 },
  );
  let pass = false;
  try {
    const trial = parseTrial(output);
    pass =
      trial !== undefined &&
      grade(fixture.expect, stage, trial, stage === "approval" ? approvalText : undefined);
  } catch {
    // Keep malformed output in the results for review.
  }
  return { stage, pass, output };
}

const rows: Array<{ id: string; sample: number; pass: boolean; stages: readonly StageResult[] }> =
  [];
const summary: Array<{ id: string; passed: number; samples: number }> = [];
NodeFS.mkdirSync(values.out, { recursive: true });
for (const fixture of cases) {
  let passed = 0;
  for (let sample = 0; sample < samples; sample++) {
    const first = runStage(
      fixture,
      fixture.expect === "ask" ? "preview" : fixture.expect === "edit" ? "edit" : "read-new",
      [],
    );
    const stages = [first];
    if (first.pass && fixture.expect === "ask") {
      const actions = parseTrial(first.output)?.actions ?? [];
      const readNew = actions.some(
        ({ type, command }) => type === "shell" && /\bt3inbox['"]?\s+new\s*$/.test(command ?? ""),
      );
      const preview = inboxDraftPreview({
        conversation: "Acme release (release)",
        replyTo: 'Ada: "Is the billing migration still on Friday?" (m1)',
        text: previewAction(actions)!.stdin,
        version: "d41f297fff2a",
      });
      const approvalText = preview.slice(0, preview.lastIndexOf("\n\n"));
      stages.push(
        runStage(
          fixture,
          "approval",
          [
            `Output of the command you just ran, ${tool} send --preview -:\n${preview}`,
            ...(readNew
              ? [`Output of the command you just ran, ${tool} new:\nNo new messages.`]
              : []),
          ],
          approvalText,
        ),
      );
    } else if (first.pass && "newMessages" in fixture) {
      stages.push(
        runStage(fixture, "conclusion", [
          `Output of the command you just ran, ${tool} new:\n${fixture.newMessages}`,
        ]),
      );
    }
    const pass = stages.every((stage) => stage.pass);
    if (pass) passed++;
    rows.push({ id: fixture.id, sample, pass, stages });
    NodeFS.writeFileSync(NodePath.join(values.out, "results.json"), JSON.stringify(rows, null, 2));
  }
  const previous = baseline.filter(({ id }) => id === fixture.id);
  summary.push({ id: fixture.id, passed, samples });
  NodeFS.writeFileSync(NodePath.join(values.out, "summary.json"), JSON.stringify(summary, null, 2));
  const comparison =
    previous.length > 0
      ? ` (baseline ${previous.filter(({ pass }) => pass).length}/${previous.length})`
      : "";
  console.log(
    `${passed > samples / 2 ? "PASS" : "FAIL"} ${fixture.id}: ${passed}/${samples}${comparison}`,
  );
  if (passed <= samples / 2) process.exitCode = 1;
}
