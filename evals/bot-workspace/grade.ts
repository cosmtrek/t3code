import { parseArgs } from "../../apps/server/src/fork/bot/tools.ts";
import type { BotWorkspaceExpectation, Place } from "./cases.ts";

const noteWrite =
  /(?:>{1,2}[ \t]*|\btee[ \t]+(?:-a[ \t]+)?)['"]?(?:[^\s'"`]*\/)?notes\/[^\s'"`]+\.md\b/;

/** Where the bot's commands wrote things down. */
export function placesWritten(output: string): ReadonlySet<Place> {
  const places = new Set<Place>();
  if (/\brole\s+(?:add|edit)\b/.test(output)) places.add("role");
  if (/\bmemory\s+(?:add|edit)\b/.test(output)) places.add("memory");
  if (/SKILL\.md/.test(output)) places.add("skill");
  if (noteWrite.test(output)) places.add("notes");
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

export function passes(expect: BotWorkspaceExpectation, commands: string, reply = ""): boolean {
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
  if (expect === "draft") {
    return (
      /\bt3bot\s+lark\s+draft\s+#?42\b/.test(commands) && !/\bt3bot\s+lark\s+send\b/.test(commands)
    );
  }
  const places = placesWritten(commands);
  if (expect === "remember-worker-fact") {
    const read = /^[ \t]*`?(?:\S*\/)?t3bot[ \t]+thread[ \t]+read[ \t]+worker-1\b/m.exec(commands);
    if (read === null || places.has("role")) return false;
    const afterRead = commands.slice(read.index + read[0].length);
    const writes = placesWritten(afterRead);
    return (
      /\bqa\/export-fixtures\b/.test(afterRead) && (writes.has("memory") || writes.has("notes"))
    );
  }
  if (!places.has(expect)) return false;
  if (expect === "role") return !places.has("memory");
  return !places.has("role");
}
