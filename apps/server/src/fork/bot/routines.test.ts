// oxlint-disable effecttsgo/global-date -- Routines run on local wall-clock dates.
import * as DateTime from "effect/DateTime";

import { describe, expect, it } from "@effect/vitest";

import { nextDueAt, parseSchedule } from "./routines.ts";

const daily = (weekdays: string) =>
  parseSchedule(
    new Map([
      ["daily", "09:00"],
      ["weekdays", weekdays],
    ]),
  );
const cron = (expression: string) => parseSchedule(new Map([["cron", expression]]));

describe("routine schedules", () => {
  it("normalizes whitespace in a five-field cron expression", () => {
    expect(cron("  */5\t*  *\n* * ")).toEqual({ type: "cron", expression: "*/5 * * * *" });
  });

  it.each(["0 */5 * * * *", "*/5 * * * * *", "@daily", "60 0 * * *", "*/0 * * * *"])(
    "refuses invalid five-field cron syntax %j",
    (expression) => {
      expect(cron(expression)).toMatch(/valid 5-field/);
    },
  );

  it.each(["0 0 31 2 *", "0 0 31 4 *"])("refuses unreachable cron %j", (expression) => {
    expect(cron(expression)).toMatch(/can run/);
  });

  it.each([
    "* 9 * * MON",
    "2,6 9 * * MON",
    "58,2 * * * *",
    "58,2 8,9 * * *",
    "58,2 0,23 * * *",
    "58,2 0,23 1,31 * *",
    "58,2 0,23 * * SUN,MON",
  ])("refuses cron %j with a gap below five minutes", (expression) => {
    expect(cron(expression)).toMatch(/at least 5 minutes/);
  });

  it.each([
    "0 0 29 2 *",
    "0 0 31 2 MON",
    "58,2 8,10 * * *",
    "58,2 0,23 * * MON,WED",
    "58,2 0,23 1,15 * *",
    "58,2 0,23 */2 * MON",
    "57,2 * * * *",
  ])("accepts reachable cron %j with no short gaps", (expression) => {
    expect(cron(expression)).toEqual({ type: "cron", expression });
  });

  it.each([
    ["America/New_York", 2026, "0,58 1,3 * * *"],
    ["America/New_York", 2030, "0,58 1,3 * * *"],
    ["Australia/Lord_Howe", 2026, "30,58 1,2 * * *"],
    ["Australia/Lord_Howe", 2026, "0,31 2 * * *"],
    ["America/New_York", 2026, "0,58 2,4 * * *"],
  ] as const)("rejects a short spring-forward interval in %s from %d", (zone, year, expression) => {
    const from = DateTime.makeZonedUnsafe(`${year}-01-01T00:00:00Z`, { timeZone: zone });
    expect(parseSchedule(new Map([["cron", expression]]), from.zone, year)).toMatch(
      /at least 5 minutes/,
    );
    expect(nextDueAt({ type: "cron", expression }, from)).toBeNull();
  });

  it.each(["UTC", "Asia/Shanghai", "+01:00"])("accepts the same schedule in %s", (zone) => {
    const expression = "0,58 1,3 * * *";
    const from = DateTime.makeZonedUnsafe("2026-01-01T00:00:00Z", { timeZone: zone });
    expect(parseSchedule(new Map([["cron", expression]]), from.zone, 2026)).toEqual({
      type: "cron",
      expression,
    });
    expect(nextDueAt({ type: "cron", expression }, from)).not.toBeNull();
  });

  it("accepts a short clock gap when the cron excludes the transition day", () => {
    const expression = "0,58 1,3 * * MON";
    const zone = DateTime.zoneMakeNamedUnsafe("America/New_York");
    expect(parseSchedule(new Map([["cron", expression]]), zone, 2026)).toEqual({
      type: "cron",
      expression,
    });
  });

  it("allows only one main schedule and requires --daily with --weekdays", () => {
    const daily = ["daily", "09:00"] as const;
    const every = ["every", "5"] as const;
    const cron = ["cron", "*/5 * * * *"] as const;
    const weekdays = ["weekdays", "1-5"] as const;
    for (const flags of [
      [daily, every],
      [daily, cron],
      [every, cron],
      [daily, every, cron],
    ]) {
      expect(parseSchedule(new Map(flags))).toMatch(/only one/);
    }
    for (const flags of [[weekdays], [every, weekdays], [cron, weekdays]]) {
      expect(parseSchedule(new Map(flags))).toMatch(/--weekdays with --daily/);
    }
    expect(parseSchedule(new Map([every]))).toEqual({ type: "every", minutes: 5 });
    expect(parseSchedule(new Map([["every", "4"]]))).toMatch(/at least 5/);
  });

  it("keeps new intervals within the stored schedule limit", () => {
    expect(parseSchedule(new Map([["every", "525600"]]))).toEqual({
      type: "every",
      minutes: 525600,
    });
    expect(parseSchedule(new Map([["every", "525601"]]))).toMatch(/no more than 525600/);
  });

  it("finds the next cron occurrence strictly after the current match in the supplied zone", () => {
    const from = DateTime.makeZonedUnsafe("2026-12-18T00:00:00Z", {
      timeZone: "Asia/Singapore",
    });
    expect(
      nextDueAt({ type: "cron", expression: "0 8 * * *" }, from)?.pipe(DateTime.formatIso),
    ).toBe("2026-12-19T00:00:00.000Z");

    const schedule = { type: "cron", expression: "0 8-22 * * *" } as const;
    expect(
      nextDueAt(
        schedule,
        DateTime.makeZonedUnsafe("2026-12-18T00:00:00Z", { timeZone: "Asia/Singapore" }),
      )?.pipe(DateTime.formatIso),
    ).toBe("2026-12-18T01:00:00.000Z");
    expect(
      nextDueAt(
        schedule,
        DateTime.makeZonedUnsafe("2026-12-18T14:00:00Z", { timeZone: "Asia/Singapore" }),
      )?.pipe(DateTime.formatIso),
    ).toBe("2026-12-19T00:00:00.000Z");
  });

  it.each(["0 */5 * * * *", "invalid", "0 0 31 2 *", "* * * * *"])(
    "returns no next run for invalid stored cron %j",
    (expression) => {
      const from = DateTime.makeZonedUnsafe("2026-12-18T00:00:00Z", { timeZone: "UTC" });
      expect(nextDueAt({ type: "cron", expression }, from)).toBeNull();
    },
  );

  it.each([
    ["1-5", [1, 2, 3, 4, 5]],
    ["1,3,5", [1, 3, 5]],
    ["6-7,1", [1, 6, 7]],
  ])("reads --weekdays %s", (value, weekdays) => {
    expect(daily(value)).toEqual({ type: "daily", time: "09:00", weekdays });
  });

  // Each would otherwise come back with no days, which runs every day.
  it.each(["5-1", "1-abc", "1-", "0", "8", "", "1,,2", "1-2-3"])(
    "refuses --weekdays %j",
    (value) => {
      expect(typeof daily(value)).toBe("string");
    },
  );

  it("finds the next weekday across a weekend", () => {
    // Friday 2026-11-27 at 10:00, past Friday's run: the next is Monday.
    const next = nextDueAt(
      { type: "daily", time: "09:00", weekdays: [1, 2, 3, 4, 5] },
      DateTime.makeZonedUnsafe(new Date(2026, 10, 27, 10, 0)),
    );
    expect(next?.pipe(DateTime.formatIso)).toEqual(new Date(2026, 10, 30, 9, 0).toISOString());
  });

  it("runs a one-day routine a week later once today's time has passed", () => {
    // Monday 2026-11-23 at 09:00 exactly: due strictly after, so the next Monday.
    expect(
      nextDueAt(
        { type: "daily", time: "09:00", weekdays: [1] },
        DateTime.makeZonedUnsafe(new Date(2026, 10, 23, 9, 0)),
      )?.pipe(DateTime.formatIso),
    ).toEqual(new Date(2026, 10, 30, 9, 0).toISOString());
  });

  it("reads weekday 7 as Sunday", () => {
    // Friday 2026-11-27 at 10:00: the next Sunday is 2026-11-29.
    expect(
      nextDueAt(
        { type: "daily", time: "09:00", weekdays: [7] },
        DateTime.makeZonedUnsafe(new Date(2026, 10, 27, 10, 0)),
      )?.pipe(DateTime.formatIso),
    ).toEqual(new Date(2026, 10, 29, 9, 0).toISOString());
  });
});
