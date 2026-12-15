import { expect, it } from "vite-plus/test";
import { isRasterIconUrl } from "./contextChipIconUrl";

it("rejects Local ACP icon references before native chip loading", () => {
  for (const iconUrl of [
    "fork-icon:deepseek",
    "data:image/png;base64,AAAA",
    "DATA:image/png;base64,AAAA",
    "https://example.com/icon.svg",
  ]) {
    expect(isRasterIconUrl(iconUrl)).toBe(false);
  }
  expect(isRasterIconUrl("https://example.com/icon.png")).toBe(true);
  expect(isRasterIconUrl("file:///icon.png")).toBe(true);
});
