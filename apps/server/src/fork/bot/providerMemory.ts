// oxlint-disable effecttsgo/node-builtin-import -- Match paths using the host's path rules.
import * as NodePath from "node:path";

export function disablesProviderMemory(stateDir: string, cwd: string | null): boolean {
  if (cwd === null || !NodePath.isAbsolute(cwd)) return false;
  const relative = NodePath.relative(NodePath.join(stateDir, "bots"), cwd);
  if (NodePath.isAbsolute(relative)) return false;
  const [botId, workspace, memory, ...rest] = relative.split(NodePath.sep);
  return (
    botId !== "" &&
    botId !== ".." &&
    workspace === "workspace" &&
    (memory === undefined || memory === "memory") &&
    rest.length === 0
  );
}
