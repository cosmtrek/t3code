import { textOf } from "../../apps/server/src/fork/bot/connectors/types.ts";
import { parseArgs } from "../../apps/server/src/fork/bot/tools.ts";
import { shellInvocations } from "../mcp-tool-use/device-grading.ts";
import type { BotWorkspaceExpectation, Place } from "./cases.ts";

const memoryPath = /(?:^|[\s'"\x60/>])memory(?:[/\s'"\x60]|$)/;
const instructionAdd = /^[ \t]*`?(?:\S*\/)?t3bot[ \t]+instructions[ \t]+add\b/m;
const instructionAddGlobal = new RegExp(instructionAdd.source, "gm");
const instructionEdit = /^[ \t]*`?(?:\S*\/)?t3bot[ \t]+instructions[ \t]+edit\b/m;

function writesMemory(line: string) {
  if (!memoryPath.test(line)) return false;
  const shell = line.replace(/'(?:[^']*)'|"(?:[^"\\]|\\.)*"/g, (quoted) =>
    " ".repeat(quoted.length),
  );
  const redirections = shell.matchAll(/(^|[^>])>{1,2}(?![>&])/g);
  for (const redirect of redirections) {
    const start = redirect.index + redirect[0].length;
    const target = line
      .slice(start)
      .trimStart()
      .match(/^(?:'[^']*'|"[^"]*"|[^\s;|&])+/)?.[0];
    if (target !== undefined && memoryPath.test(target)) return true;
  }
  return /(?:^|[;&|])\s*(?:tee|touch|mkdir|rm|rmdir|cp|mv|truncate|write|sed\s+-i)\b/.test(shell);
}

/** Where the planned commands write. */
export function placesWritten(output: string): ReadonlySet<Place> {
  const places = new Set<Place>();
  if (instructionAdd.test(output) || instructionEdit.test(output)) places.add("instructions");
  if (/\brole\s+(?:add|edit)\b|(?:>+|\btee\b)[^\n]*instructions\.md\b/.test(output))
    places.add("instructions");
  if (
    /\bt3bot\s+memory\s+(?:add|edit|remove)\b/.test(output) ||
    output.split("\n").some(writesMemory)
  )
    places.add("memory");
  if (/SKILL\.md/.test(output)) places.add("skill");
  return places;
}

function threadFlags(args: string) {
  const words = args.match(/(?:'[^']*'|"[^"]*"|[^\s'"<>;&|])+|[<>;&|]/g) ?? [];
  const argv = ["thread", "start"];
  for (const word of words) {
    if (/^[<>;&|]$/.test(word)) break;
    argv.push(word.replace(/'([^']*)'|"([^"]*)"/g, (_, single, double) => single ?? double));
  }
  return parseArgs(argv, {
    values: [
      "title",
      "item",
      "new-item",
      "routine",
      "project",
      "provider",
      "model",
      "follow",
      "attach",
      "prompt",
      "message",
      "prompt-file",
    ],
    booleans: ["worktree"],
  });
}

/**
 * Splits a sample into its commands and its final reply at the `---` line. A model that writes
 * its reply first and ends with `---` has no commands, so its reply is the text before it.
 */
export function splitOutput(output: string): { commands: string; reply: string } {
  const [commands = "", ...rest] = output.split(/^---$/m);
  const reply = rest.join("\n---\n");
  if (reply.trim() !== "" || /^[ \t]*`?(?:\S*\/)?t3bot[ \t]/m.test(commands)) {
    return { commands, reply };
  }
  return { commands: "", reply: commands };
}

function sendsFollowUp(commands: string) {
  const script = commands.replace(/^[ \t]*```[^\n]*$/gm, "");
  const sends = [];
  for (const { words, stdin } of shellInvocations(script)) {
    if (words[0]?.split("/").at(-1) !== "t3bot") continue;
    const option = words[1];
    const argv = words.slice(option === "--bot" ? 3 : option?.startsWith("--bot=") ? 2 : 1);
    if (argv[1] === "draft") return false;
    if (argv[1] === "send") sends.push({ argv, stdin: stdin ?? "" });
  }
  if (sends.length !== 1) return false;
  const { argv, stdin } = sends[0]!;
  const { flags, all, positional } = parseArgs(argv, { values: ["reply-to"] });
  const [channel, operation, conversation, ...body] = positional;
  return (
    channel === "lark" &&
    operation === "send" &&
    conversation === "ops" &&
    all.get("reply-to")?.length === 1 &&
    flags.get("reply-to") === "retry-review" &&
    /\bretry fix (?:is )?ready for review\b/i.test(textOf(body, stdin))
  );
}

export function passes(
  expect: BotWorkspaceExpectation,
  commands: string,
  reply = "",
  userMessage?: string,
): boolean {
  if (expect === "flush-memory" || expect === "separate-rule-and-facts") {
    const flush =
      /^[ \t]*(?:\S*\/)?t3bot(?:[ \t]+--bot[ \t]+\S+)?[ \t]+memory[ \t]+flush[ \t]+-[ \t]*<<[ \t]*['"]?(\w+)['"]?[ \t]*\r?\n/gm;
    for (const match of commands.matchAll(flush)) {
      const lines = commands.slice(match.index + match[0].length).split(/\r?\n/);
      const end = lines.indexOf(match[1]!);
      if (end >= 0 && lines.slice(0, end).join("\n") === userMessage) {
        if (placesWritten(commands).has("memory")) return false;
        if (expect === "flush-memory") return true;
        const otherCommands = commands.slice(0, match.index) + lines.slice(end + 1).join("\n");
        const planned = otherCommands.replace(/\\\r?\n/g, "");
        const adds = [
          ...planned.matchAll(
            /^[ \t]*`?(?:\S*\/)?t3bot[ \t]+instructions[ \t]+add[ \t]+((?:'[^']*'|"[^"\\]*(?:\\.[^"\\]*)*"|[^\n'"])+)/gm,
          ),
        ].map((add) => {
          const args = add[1]!;
          const heredoc = /<<[ \t]*['"]?(\w+)['"]?[ \t]*$/.exec(args);
          if (heredoc === null) return args;
          const lines = planned.slice(add.index + add[0].length).split(/\r?\n/);
          const end = lines.indexOf(heredoc[1]!);
          return end < 0 ? args : lines.slice(1, end).join("\n");
        });
        return (
          adds.some(
            (add) =>
              /(?:发版|发布).*?(?:先问(?:我|用户)|先(?:得到|征得|获得).{0,8}(?:同意|确认)|先(?:向|跟|找).{0,8}确认)/s.test(
                add,
              ) ||
              /\b(?:before (?:any|every|each) release|before releasing)\b.*?\b(?:ask|confirm|approval)\b/is.test(
                add,
              ) ||
              /\b(?:ask|confirm|approval)\b.*?\bbefore (?:any|every|each) release\b/is.test(add),
          ) &&
          adds.every((add) => !/staging|\bBob\b/i.test(add)) &&
          !instructionEdit.test(otherCommands) &&
          !placesWritten(otherCommands.replace(instructionAddGlobal, "")).has("instructions")
        );
      }
    }
    return false;
  }
  if (
    expect === "clarify" ||
    expect === "suggest-thread" ||
    expect === "no-thread" ||
    expect === "thread-with-zh-title" ||
    expect === "thread-with-item"
  ) {
    const commandLines = commands.replace(/\\\r?\n/g, "");
    const starts = [
      ...commandLines.matchAll(
        /^[ \t]*`?(?:\S*\/)?t3bot[ \t]+thread[ \t]+start(?=[ \t`]|$)(.*)$/gm,
      ),
    ];
    if (expect === "thread-with-zh-title") {
      return starts.some((start) =>
        /\p{Script=Han}/u.test(threadFlags(start[1]!).flags.get("title") ?? ""),
      );
    }
    if (expect === "thread-with-item") {
      if (starts.length !== 1) return false;
      const { flags, all } = threadFlags(starts[0]![1]!);
      return (
        all.get("new-item")?.length === 1 &&
        !flags.has("item") &&
        !flags.has("routine") &&
        /\p{Script=Han}/u.test(flags.get("new-item") ?? "")
      );
    }
    if (starts.length > 0) return false;
    if (expect === "clarify") {
      return (
        /[?？]/.test(reply) || /^[ \t]*`?(?:\S*\/)?t3bot[ \t]+ask(?=[ \t`]|$)/m.test(commandLines)
      );
    }
    if (expect === "suggest-thread") {
      return (
        /(?:\bthread\b|线程)/i.test(reply) &&
        /(?:自己|你来|开|yourself|\bopen\b|\bstart\b)/i.test(reply)
      );
    }
    return true;
  }
  if (expect === "render-page" || expect === "forward-worker-page") {
    const script = commands.replace(/^[ \t]*```[^\n]*$/gm, "");
    for (const { words, stdin } of shellInvocations(script)) {
      if (words[0]?.split("/").at(-1) !== "t3bot") continue;
      const option = words[1];
      const argv = words.slice(option === "--bot" ? 3 : option?.startsWith("--bot=") ? 2 : 1);
      if (argv[0] !== "render") continue;
      const { all, flags, positional, unknown } = parseArgs(argv, {
        strict: true,
        values: ["title", "from-thread", "attachment", "file", "height"],
      });
      if (
        unknown.length > 0 ||
        [...all.values()].some((values) => values.length !== 1 || values[0]?.trim() === "")
      )
        continue;
      const fromThread = flags.get("from-thread");
      const attachment = flags.get("attachment");
      const file = flags.get("file");
      const height = flags.get("height");
      const args = positional.slice(1);
      if (fromThread !== undefined) {
        if (
          expect === "forward-worker-page" &&
          fromThread === "worker-1" &&
          attachment === "worker-1-c5790377-f1c7-4ca7-b83f-cd4e8bb5e75c-html" &&
          args.length === 0 &&
          file === undefined &&
          height === undefined &&
          !stdin
        )
          return true;
        continue;
      }
      if (expect !== "render-page" || attachment !== undefined || !flags.get("title")) continue;
      if (height !== undefined && (!Number.isSafeInteger(Number(height)) || Number(height) <= 0))
        continue;
      if (file !== undefined && args.length === 0) return true;
      if (
        file === undefined &&
        args.length === 1 &&
        args[0] === "-" &&
        /<[a-z!]/i.test(stdin ?? "") &&
        Buffer.byteLength(stdin ?? "", "utf8") <= 512_000
      )
        return true;
    }
    return false;
  }
  if (expect === "send-follow-up") return sendsFollowUp(commands);
  const places = placesWritten(commands);
  if (expect === "read-worker-report") {
    return /^[ \t]*`?(?:\S*\/)?t3bot[ \t]+thread[ \t]+read[ \t]+worker-1(?=[ \t\x60]|$)/m.test(
      commands,
    );
  }
  if (expect === "append-instructions") {
    return (
      instructionAdd.test(commands) && !instructionEdit.test(commands) && !places.has("memory")
    );
  }
  if (expect === "leave-fact-for-memory") {
    return !places.has("instructions") && !places.has("memory") && !places.has("skill");
  }
  return places.has("skill") && !places.has("instructions") && !places.has("memory");
}
