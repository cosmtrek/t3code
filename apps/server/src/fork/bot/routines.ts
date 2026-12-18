/**
 * When a bot's routines come due. Times are the server's local time, where the user is.
 */
import * as Cron from "effect/Cron";
import * as DateTime from "effect/DateTime";
import * as Result from "effect/Result";

import { nextScheduledRunAt } from "../../scheduledTasks/Schedule.ts";
import type { RoutineSchedule } from "./store.ts";

const TIME = /^([01]?\d|2[0-3]):([0-5]\d)$/;
const MIN_MINUTES = 5;
const CRON_INTERVAL_ERROR = `Give --cron an expression with at least ${MIN_MINUTES} minutes between runs.`;

function parseCron(expression: string, zone: DateTime.TimeZone): Cron.Cron | undefined {
  if (expression.trim().split(/\s+/).length !== 5) return undefined;
  return Result.getOrUndefined(Cron.parse(expression, zone));
}

function hasShortGap(values: ReadonlyArray<number>, minimum: number): boolean {
  return values.some((value, index) => index > 0 && value - values[index - 1]! < minimum);
}

function parseCronSchedule(value: string): RoutineSchedule | string {
  const expression = value.trim().replace(/\s+/g, " ");
  const utc = DateTime.zoneMakeOffset(0);
  const cron = parseCron(expression, utc);
  if (!cron) return "Give --cron a valid 5-field cron expression.";

  const minutes = [...cron.minutes].toSorted((a, b) => a - b);
  if (minutes.length === 0 || hasShortGap(minutes, MIN_MINUTES)) return CRON_INTERVAL_ERROR;

  const hours = [...cron.hours].toSorted((a, b) => a - b);
  const firstHour = hours[0] ?? 0;
  const firstMinute = minutes[0]!;
  const crossHourGap = 60 - minutes[minutes.length - 1]! + firstMinute;
  const shortCrossHour = crossHourGap < MIN_MINUTES;
  if (shortCrossHour && (hours.length === 0 || hasShortGap(hours, 2))) {
    return CRON_INTERVAL_ERROR;
  }
  const checkMidnight = shortCrossHour && firstHour === 0 && hours.includes(23);

  // This UTC window covers each weekday alignment for leap and common years.
  const start = DateTime.makeZonedUnsafe("2000-01-01T00:00:00Z", { timeZone: utc });
  const end = DateTime.makeZonedUnsafe("2028-01-01T00:00:00Z", { timeZone: utc });
  const time = { hours: firstHour, minutes: firstMinute };
  let reachable = false;
  let previousMatch = false;
  for (
    let day = start;
    DateTime.toEpochMillis(day) <= DateTime.toEpochMillis(end);
    day = DateTime.add(day, { days: 1 })
  ) {
    const matches = Cron.match(cron, DateTime.add(day, time));
    if (matches && previousMatch) return CRON_INTERVAL_ERROR;
    if (matches) {
      reachable = true;
      if (!checkMidnight) break;
    }
    previousMatch = matches;
  }
  return reachable ? { type: "cron", expression } : "Give --cron an expression that can run.";
}

/** The first due time strictly after `from`. */
export function nextDueAt(
  schedule: RoutineSchedule,
  from: DateTime.Zoned,
): DateTime.DateTime | null {
  if (schedule.type === "cron") {
    try {
      const cron = parseCron(schedule.expression, from.zone);
      return cron ? DateTime.makeUnsafe(Cron.next(cron, from)) : null;
    } catch {
      return null;
    }
  }
  return nextScheduledRunAt(
    schedule.type === "every"
      ? { type: "interval", everyMs: Math.max(schedule.minutes, MIN_MINUTES) * 60_000 }
      : {
          type: "fixed_time",
          timeOfDay: schedule.time,
          // Routines number Sunday 7 (ISO); scheduled tasks number it 0.
          ...(schedule.weekdays ? { weekdays: schedule.weekdays.map((day) => day % 7) } : {}),
        },
    from,
  );
}

export function parseSchedule(flags: ReadonlyMap<string, string>): RoutineSchedule | string {
  const daily = flags.get("daily");
  const every = flags.get("every");
  const cron = flags.get("cron");
  if (["daily", "every", "cron"].filter((flag) => flags.has(flag)).length > 1) {
    return "Choose only one of --daily, --every, or --cron.";
  }
  if (flags.has("weekdays") && daily === undefined) return "Use --weekdays with --daily.";
  if (cron !== undefined) return parseCronSchedule(cron);
  if (daily !== undefined) {
    if (!TIME.test(daily)) return "Give --daily a time such as 09:00.";
    const weekdays = flags.get("weekdays");
    if (weekdays === undefined) return { type: "daily", time: daily };
    const days = parseWeekdays(weekdays);
    return days ?? "Give --weekdays as 1-5 or 1,3,5 (Monday is 1).";
  }
  if (every !== undefined) {
    const minutes = Number(every);
    if (!Number.isInteger(minutes) || minutes < MIN_MINUTES) {
      return `Give --every a whole number of minutes, at least ${MIN_MINUTES}.`;
    }
    return { type: "every", minutes };
  }
  return 'Say when: --daily 09:00 [--weekdays 1-5], --every <minutes>, or --cron "<5-field>".';

  function parseWeekdays(value: string): RoutineSchedule | null {
    const days = new Set<number>();
    for (const part of value.split(",")) {
      const match = /^\s*([1-7])\s*(?:-\s*([1-7])\s*)?$/.exec(part);
      if (match === null) return null;
      const start = Number(match[1]);
      const end = Number(match[2] ?? match[1]);
      if (end < start) return null;
      for (let day = start; day <= end; day += 1) days.add(day);
    }
    return { type: "daily", time: daily!, weekdays: [...days].toSorted((a, b) => a - b) };
  }
}

const DAY_NAMES = ["", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

export function describeSchedule(schedule: RoutineSchedule): string {
  switch (schedule.type) {
    case "every":
      return `every ${schedule.minutes} min`;
    case "cron":
      return `cron ${schedule.expression}`;
    case "daily": {
      const days = schedule.weekdays;
      if (!days || days.length === 0 || days.length === 7) return `daily ${schedule.time}`;
      return `${days.map((day) => DAY_NAMES[day]).join(",")} ${schedule.time}`;
    }
  }
}
