import { expect, it } from "vite-plus/test";
import { formatBotRoutineTime } from "./botSchedule";

it("shows the local time today, and a day and time for future dates without seconds", () => {
  const now = Date.parse("2026-11-29T13:00:00Z");
  expect(formatBotRoutineTime("2026-11-29T13:21:35Z", now, "Asia/Singapore")).toBe("21:21");
  expect(formatBotRoutineTime("2026-11-29T16:31:35Z", now, "Asia/Singapore")).toBe(
    "tomorrow at 00:31",
  );
  expect(formatBotRoutineTime("invalid", now, "Asia/Singapore")).toBe("");
});
