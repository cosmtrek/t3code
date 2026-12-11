import { builtInSourceControlDefinitions } from "@t3tools/source-control-definitions/registry";
import { createOverlaySourceControlRegistry } from "@t3tools/fork-client/forges";

export const externalSourceControlDefinitions = createOverlaySourceControlRegistry(
  builtInSourceControlDefinitions,
);
export const sourceControlDefinitions = externalSourceControlDefinitions.registry;

/** A host CLI command that merges or closes a change request, such as `gh pr merge`. */
export const isChangeRequestCloseCommand = (command: string) =>
  sourceControlDefinitions.definitions.some(
    (definition) => definition.changeRequestCloseCommand?.test(command) === true,
  );

// A quoted or bare shell word. An unclosed quote, as `cd x && /bin/zsh -lc "gh pr merge 19"`
// leaves after the match, runs to the end. A closed one right after `=` stays in that word and is
// unquoted before matching, so `--id="19"` names 19 and `--subject="20"` names none, while the
// wrapper's closing quote in `-lc "gh pr merge 19" > "log"` still ends the word `19`.
const SHELL_WORD =
  /"((?:\\[\s\S]|[^"\\])*)"?|'([^']*)'?|((?:\\[\s\S]|[^\s"'\\])+(?:(?<==)(?:"(?:\\[\s\S]|[^"\\])*"|'[^']*'))?)/gu;
// A whole word that names one, so a number inside `--subject "Release 20"` does not. Of the
// hosts' close commands only Azure's selects one with a flag, so `--subject=2026` and
// `--body=<pull request URL>` are option text.
const NAMED_CHANGE_REQUEST = /^(?:--id=)?#?(\d+)$|^(?!-)\S*\/(?:pulls?|merge_requests)\/(\d+)\/?$/u;
// Codex runs a command as `<shell> -lc <script>`, quoting the script in pieces such as
// `"gh pr merge --body \"it's done"'!"'`, so the words are read from the script the shell gets.
const SHELL_WRAPPER = /^\S+ -l?c ((?:"(?:\\[\s\S]|[^"\\])*"|'[^']*')+)$/u;

const CLOSE_OPTIONS_WITH_VALUE = new Set([
  "--body",
  "--body-file",
  "--subject",
  "--message",
  "--repo",
  "--match-head-commit",
  "--merge-commit-message",
  "--squash-commit-message",
  "--status",
  "-R",
  "-m",
  "-F",
]);

function changeRequestNumberInArgument(
  word: string,
  definition: (typeof sourceControlDefinitions.definitions)[number],
): number | undefined {
  let link = null;
  if (/^https?:\/\//iu.test(word)) {
    try {
      link = definition.parseChangeRequestUrl(new URL(word));
    } catch {}
  }
  if (link !== null) return link.number;
  const [, number, urlNumber] = NAMED_CHANGE_REQUEST.exec(word) ?? [];
  const target = number ?? urlNumber;
  return target === undefined ? undefined : Number(target);
}

/**
 * The change request numbers a merge or close command names, or "any" when one names none, as a
 * bare `gh pr merge` on the checked-out branch or `gh stack merge` does.
 */
export function changeRequestsClosedBy(input: string): ReadonlySet<number> | "any" {
  const [, script] = SHELL_WRAPPER.exec(input) ?? [];
  const command =
    script === undefined
      ? input
      : Array.from(
          script.matchAll(SHELL_WORD),
          ([, double, single]) => double?.replace(/\\([\\"$`])/gu, "$1") ?? single,
        ).join("");
  const named = new Set<number>();
  let explicitTarget = false;
  for (const definition of sourceControlDefinitions.definitions) {
    const close = definition.changeRequestCloseCommand;
    if (close === undefined) continue;
    for (const match of command.matchAll(new RegExp(close.source, `${close.flags}g`))) {
      // From the match's start, since Azure's match runs through `--id` to `--status`.
      const args = command.slice(match.index).split(/[;&|\n]/u, 1)[0] ?? "";
      // Every host's merge and close takes one change request, so any later one is option text.
      let target: number | undefined;
      let skipValue = false;
      let hasArgument = false;
      let end = -1;
      for (const { 0: fragment, 1: double, 2: single, 3: bare, index } of args.matchAll(
        SHELL_WORD,
      )) {
        // The tail of a word such as `"Fix for "19` is not a whole word.
        const continues = index === end;
        end = index + fragment.length;
        if (continues) continue;
        // A comment ends the command.
        if (bare !== undefined && /^#(?!\d+$)/u.test(bare)) break;
        const word = double ?? single ?? bare?.replace(/\\([\s\S])|["']/gu, "$1") ?? "";
        if (skipValue) {
          skipValue = false;
          continue;
        }
        if (CLOSE_OPTIONS_WITH_VALUE.has(word)) {
          skipValue = true;
          continue;
        }
        target = changeRequestNumberInArgument(word, definition);
        if (target !== undefined) break;
        if (index >= match[0].length && !word.startsWith("-")) hasArgument = true;
      }
      if (target === undefined && !hasArgument) return "any";
      explicitTarget = true;
      if (target !== undefined) named.add(target);
    }
  }
  return explicitTarget ? named : "any";
}
