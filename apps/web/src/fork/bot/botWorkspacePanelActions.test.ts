import { expect, it } from "vite-plus/test";
import { shouldOpenBotWorkspace } from "./botWorkspacePanelActions";

it("closes an open Profile and opens Profile from any other panel state", () => {
  expect(shouldOpenBotWorkspace(true, true)).toBe(false);
  expect(shouldOpenBotWorkspace(true, false)).toBe(true);
  expect(shouldOpenBotWorkspace(false, true)).toBe(true);
  expect(shouldOpenBotWorkspace(false, false)).toBe(true);
});
