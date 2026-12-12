// oxlint-disable effecttsgo/node-builtin-import -- Exercise host path separators.
import * as NodePath from "node:path";
import { describe, expect, it } from "vite-plus/test";
import { disablesProviderMemory } from "./providerMemory.ts";

describe("disablesProviderMemory", () => {
  const stateDir = NodePath.resolve("server-state");
  const cwd = (...parts: string[]) => NodePath.join(stateDir, ...parts);

  it("matches bot work and memory directories from cwd alone", () => {
    expect(disablesProviderMemory(stateDir, cwd("bots", "bot-id", "workspace"))).toBe(true);
    expect(disablesProviderMemory(stateDir, cwd("bots", "bot-id", "workspace", "memory"))).toBe(
      true,
    );
  });

  it("preserves provider memory for worker directories and other paths", () => {
    for (const path of [
      null,
      "bots/bot-id/workspace",
      cwd("bots", "workspace"),
      cwd("bots", "bot-id", "workspace", "worker"),
      cwd("bots", "bot-id", "workspace", "memory", "subfolder"),
      cwd("bots-other", "bot-id", "workspace"),
      cwd("projects", "project", "workspace"),
    ]) {
      expect(disablesProviderMemory(stateDir, path)).toBe(false);
    }
  });
});
