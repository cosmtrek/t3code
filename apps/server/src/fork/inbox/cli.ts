import * as NodeSea from "node:sea";

import { runInboxTool } from "./toolCli.ts";

export const INBOX_TOKEN_FILE = "inbox-token";
export const INBOX_TOOL = "t3inbox";
const SHELL_HEADER = "#!/bin/sh\n# Written by the T3 Code server.\n";

export const quoteInboxPath = (word: string) =>
  /^[\w@%+=:,./-]+$/.test(word) ? word : `'${word.replaceAll("'", "'\\''")}'`;

export function inboxCliFiles(contextDir: string, stateDir: string, delegationId: string) {
  const args = [contextDir, stateDir, delegationId];
  const executable = quoteInboxPath(process.execPath);
  if (NodeSea.isSea()) {
    return [
      {
        name: INBOX_TOOL,
        mode: 0o755,
        content: `${SHELL_HEADER}exec ${executable} __inbox-tool ${args.map(quoteInboxPath).join(" ")} "$@"\n`,
      },
    ];
  }
  return [
    {
      name: `${INBOX_TOOL}.mjs`,
      content: `// Written by the T3 Code server; do not edit.
import { readFileSync } from "node:fs";
await (${runInboxTool.toString()})(${args.map((arg) => JSON.stringify(arg)).join(", ")}, process.argv.slice(2), readFileSync);
`,
    },
    {
      name: INBOX_TOOL,
      mode: 0o755,
      content: `${SHELL_HEADER}ELECTRON_RUN_AS_NODE=1 exec ${executable} ${quoteInboxPath(`${contextDir}/${INBOX_TOOL}.mjs`)} "$@"\n`,
    },
  ];
}
