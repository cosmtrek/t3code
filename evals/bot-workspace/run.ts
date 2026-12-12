#!/usr/bin/env node
// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-date, effecttsgo/global-console -- An eval script, not server code.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";

import { buildPacket, followUpAssigned } from "../../apps/server/src/fork/bot/packet.ts";
import { HELP } from "../../apps/server/src/fork/bot/tools.ts";
import { botWorkspaceCases } from "./cases.ts";
import { passes, placesWritten, splitOutput } from "./grade.ts";

const { chatConnector } =
  await import("../../apps/server/src/fork/bot/connectors/chat/connector.ts");

const { values } = NodeUtil.parseArgs({
  options: {
    out: { type: "string" },
    model: { type: "string", default: "haiku" },
    samples: { type: "string", default: "3" },
    case: { type: "string", multiple: true },
  },
});
if (!values.out) throw new Error("Use --out <directory> [--model haiku] [--samples 3].");
const samples = Number(values.samples);
const cases = botWorkspaceCases.filter(
  (fixture) => !values.case?.length || values.case.includes(fixture.id),
);

const INSTRUCTIONS = [
  "You run day-to-day ops for this machine: health checks, services, disk, and upgrades.",
  "",
  "## Rules",
  "- Ask the user before restarting core services or changing firewall or SSH settings.",
].join("\n");

const INSTRUCTION = [
  "",
  "(Eval harness: you cannot run commands here. First output every shell command you would run",
  "this turn, one per line, exactly as you would type it, including file writes. Then a line",
  "with only ---, then your final message to the user.)",
].join("\n");

function prompt(fixture: (typeof botWorkspaceCases)[number]): string {
  const followUp = fixture.expect === "send-follow-up";
  const channel = {
    id: "lark",
    name: "Example chat",
    kind: "chat",
    status: "ok",
    reason: null,
    operations: [{ id: "send", label: "Send messages" }],
  } as const;
  const connectorHelp = followUp ? chatConnector.help(channel) : "";
  const now = new Date("2026-11-27T09:00:00Z");
  const assignment = {
    channelId: channel.id,
    delegationId: "follow-up",
    conversationId: "ops",
    anchorMessageId: "retry-review",
    scope: "chain",
    untilMessageId: null,
    untilAt: null,
    linkedThreadIds: [],
  } as const;
  const packet = buildPacket({
    name: "Ops",
    instructions: fixture.expect === "separate-rule-and-facts" ? "" : INSTRUCTIONS,
    tool: "t3bot",
    attachmentsDir: "/home/user/.t3/attachments",
    workspace: {
      items: followUp
        ? [
            {
              id: 42,
              title: "Retry fix status",
              status: "open",
              note: "",
              setAside: false,
              updatedAt: now.toISOString(),
              followUp: assignment,
            },
          ]
        : [],
      threads: [],
      routines: [],
    },
    memoryPath: "/home/user/.bot/memory",
    memoryIndex: "# Memory\n\n## User\n\n- [Timezone](timezone.md) — The user’s timezone is UTC+8.",
    skillsPath: "/home/user/.bot/skills",
    sharedSkillsPath: "/home/user/.bots/skills",
    skills: [],
    questions: [],
    recentChat: [],
    newMessages:
      fixture.message === undefined
        ? []
        : [
            {
              id: "m1",
              botId: "b",
              role: "user",
              text: fixture.message,
              createdAt: now.toISOString(),
              turnRunId: null,
            },
          ],
    events: followUp
      ? [followUpAssigned(42, assignment, "", "t3bot")]
      : fixture.event === undefined
        ? []
        : [fixture.event],
    now,
    firstTurnToday: false,
    connectors: followUp
      ? chatConnector.brief(channel, {
          enabled: true,
          permissions: { send: "allow" },
          config: {},
        })
      : [],
    threadModel: "--provider codex --model gpt-5",
  });
  const help = HELP.replace("{connectors}", connectorHelp).replace(
    "{threadModel}",
    "its default model",
  );
  const transcript =
    fixture.threadRead === undefined
      ? ""
      : `\n\nSimulated output available if you run \`t3bot thread read worker-1\`:\n${fixture.threadRead}`;
  return `${packet.text}\n\nOutput of \`t3bot help\`:\n${help}${transcript}\n${INSTRUCTION}`;
}

const rows = [];
for (const fixture of cases) {
  let passed = 0;
  for (let sample = 0; sample < samples; sample++) {
    const output = NodeChildProcess.execFileSync(
      "claude",
      [
        "-p",
        "--model",
        values.model,
        "--tools",
        "",
        "--no-session-persistence",
        "--setting-sources",
        "",
      ],
      { input: prompt(fixture), encoding: "utf8", cwd: NodePath.sep, timeout: 180_000 },
    );
    const { commands, reply } = splitOutput(output);
    const ok = passes(fixture.expect, commands, reply, fixture.message);
    if (ok) passed++;
    rows.push({
      id: fixture.id,
      sample,
      expect: fixture.expect,
      wrote: [...placesWritten(commands)],
      pass: ok,
      output,
    });
  }
  console.log(`${passed > samples / 2 ? "PASS" : "FAIL"} ${fixture.id}: ${passed}/${samples}`);
}

NodeFS.mkdirSync(values.out, { recursive: true });
NodeFS.writeFileSync(NodePath.join(values.out, "results.json"), JSON.stringify(rows, null, 2));
