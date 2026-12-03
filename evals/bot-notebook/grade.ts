import { parseArgs } from "../../apps/server/src/fork/bot/tools.ts";
import type { BotNotebookExpectation, Place } from "./cases.ts";

/** Where the bot's commands wrote things down. */
export function placesWritten(output: string): ReadonlySet<Place> {
  const places = new Set<Place>();
  if (/\brole\s+(?:add|edit)\b/.test(output)) places.add("role");
  if (/\bmemory\s+(?:add|edit)\b/.test(output)) places.add("memory");
  if (/SKILL\.md/.test(output)) places.add("skill");
  return places;
}

function threadTitle(args: string): string {
  const words = args.match(/(?:'[^']*'|"[^"]*"|[^\s'"<>;&|])+|[<>;&|]/g) ?? [];
  const argv = ["thread", "start"];
  for (const word of words) {
    if (/^[<>;&|]$/.test(word)) break;
    argv.push(word.replace(/'([^']*)'|"([^"]*)"/g, (_, single, double) => single ?? double));
  }
  return parseArgs(argv).flags.get("title")?.trim() ?? "";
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

export function passes(expect: BotNotebookExpectation, commands: string, reply = ""): boolean {
  if (
    expect === "clarify" ||
    expect === "suggest-thread" ||
    expect === "no-thread" ||
    expect === "thread-with-zh-title"
  ) {
    const commandLines = commands.replace(/\\\r?\n/g, "");
    const starts = [
      ...commandLines.matchAll(
        /^[ \t]*`?(?:\S*\/)?t3bot[ \t]+thread[ \t]+start(?=[ \t`]|$)(.*)$/gm,
      ),
    ];
    if (expect === "thread-with-zh-title") {
      return starts.some((start) => /\p{Script=Han}/u.test(threadTitle(start[1]!)));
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
  if (!places.has(expect)) return false;
  if (expect === "role") return !places.has("memory");
  return !places.has("role");
}
