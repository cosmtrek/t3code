import { expect, it } from "vite-plus/test";
import { shouldOpenBotProfile } from "./botPanel";

it("closes an open Profile and opens Profile from any other panel state", () => {
  expect(shouldOpenBotProfile(true, true)).toBe(false);
  expect(shouldOpenBotProfile(true, false)).toBe(true);
  expect(shouldOpenBotProfile(false, true)).toBe(true);
  expect(shouldOpenBotProfile(false, false)).toBe(true);
});
