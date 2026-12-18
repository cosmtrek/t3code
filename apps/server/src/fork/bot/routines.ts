/**
 * When a bot's routines come due. Times are the server's local time, where the user is.
 */
import * as Cron from "effect/Cron";
import * as DateTime from "effect/DateTime";
import * as Result from "effect/Result";

import { nextScheduledRunAt } from "../../scheduledTasks/Schedule.ts";
import { MAX_ROUTINE_INTERVAL_MINUTES, type RoutineSchedule } from "./store.ts";

const TIME = /^([01]?\d|2[0-3]):([0-5]\d)$/;
const MIN_MINUTES = 5;
const MIN_GAP_MS = MIN_MINUTES * 60_000;
const DAY_MS = 86_400_000;
const UTC = DateTime.zoneMakeOffset(0);
const cronChecks = new Map<string, Cron.Cron | string>();
interface SpringTransition {
  readonly time: number;
  readonly deltaMs: number;
  readonly offsetAfterMs: number;
}

const springTransitions = new Map<string, ReadonlyArray<SpringTransition>>();
const CRON_INTERVAL_ERROR = `Give --cron an expression with at least ${MIN_MINUTES} minutes between runs.`;

function parseCron(expression: string, zone: DateTime.TimeZone): Cron.Cron | undefined {
  if (expression.trim().split(/\s+/).length !== 5) return undefined;
  return Result.getOrUndefined(Cron.parse(expression, zone));
}

function hasShortGap(values: ReadonlyArray<number>, minimum: number): boolean {
  return values.some((value, index) => index > 0 && value - values[index - 1]! < minimum);
}

function springForwardTimes(
  zone: DateTime.TimeZone,
  baseYear: number,
): ReadonlyArray<SpringTransition> {
  if (!DateTime.isTimeZoneNamed(zone) || zone.id === "UTC") return [];
  const key = JSON.stringify([zone.id, baseYear]);
  const cached = springTransitions.get(key);
  if (cached !== undefined) return cached;

  const yearStart = (year: number) =>
    DateTime.makeZonedUnsafe(`${String(year).padStart(4, "0")}-01-01T00:00:00Z`, {
      timeZone: zone,
      adjustForTimeZone: true,
    }).epochMilliseconds;
  const start = yearStart(baseYear);
  const end = yearStart(baseYear + 28);
  const transitions = findSpringTransitions(zone, start, end);
  if (springTransitions.size >= 16)
    springTransitions.delete(springTransitions.keys().next().value!);
  springTransitions.set(key, transitions);
  return transitions;
}

function findSpringTransitions(
  zone: DateTime.TimeZone.Named,
  start: number,
  end: number,
): ReadonlyArray<SpringTransition> {
  const transitions: SpringTransition[] = [];
  if (
    typeof Temporal !== "undefined" &&
    typeof Temporal.ZonedDateTime.prototype.getTimeZoneTransition === "function"
  ) {
    const zoned = (time: number) =>
      Temporal.Instant.fromEpochMilliseconds(time).toZonedDateTimeISO(zone.id);
    let next = zoned(start - 1).getTimeZoneTransition("next");
    while (next !== null && next.epochMilliseconds <= end) {
      const time = next.epochMilliseconds;
      const offsetAfterMs = next.offsetNanoseconds / 1_000_000;
      const deltaMs = offsetAfterMs - zoned(time - 1).offsetNanoseconds / 1_000_000;
      if (deltaMs > 0) transitions.push({ time, deltaMs, offsetAfterMs });
      next = next.getTimeZoneTransition("next");
    }
    return transitions;
  }

  const offsetAt = (time: number) =>
    DateTime.zonedOffset(DateTime.makeZonedUnsafe(time, { timeZone: zone }));
  const formatter = new Intl.DateTimeFormat("en-US", {
    timeZone: zone.id,
    timeZoneName: "longOffset",
  });
  const offsetLabel = (time: number) =>
    formatter.formatToParts(time).find((part) => part.type === "timeZoneName")?.value;
  let previousLabel = offsetLabel(start - DAY_MS);
  // IANA transitions are more than a day apart. Narrow down only the days with an offset increase.
  for (let left = start - DAY_MS; left < end; left += DAY_MS) {
    const right = Math.min(left + DAY_MS, end);
    const label = offsetLabel(right);
    if (label === previousLabel) continue;
    previousLabel = label;
    const previousOffset = offsetAt(left);
    const offsetAfterMs = offsetAt(right);
    const deltaMs = offsetAfterMs - previousOffset;
    if (deltaMs <= 0) continue;
    let low = left;
    let high = right;
    while (high - low > 1) {
      const middle = Math.floor((low + high) / 2);
      if (offsetAt(middle) === previousOffset) low = middle;
      else high = middle;
    }
    if (high >= start) transitions.push({ time: high, deltaMs, offsetAfterMs });
  }
  return transitions;
}

function validateCron(
  expression: string,
  zone: DateTime.TimeZone,
  baseYear: number,
): Cron.Cron | string {
  const key = JSON.stringify([
    expression,
    DateTime.isTimeZoneNamed(zone) ? zone.id : zone.offset,
    baseYear,
  ]);
  const cached = cronChecks.get(key);
  if (cached !== undefined) return cached;

  const cron = parseCron(expression, zone);
  const result =
    cron === undefined
      ? "Give --cron a valid 5-field cron expression."
      : checkCron(cron, zone, baseYear);
  if (cronChecks.size >= 256) cronChecks.delete(cronChecks.keys().next().value!);
  cronChecks.set(key, result);
  return result;
}

function nextCronMillis(cron: Cron.Cron, after: number): number {
  const next = Cron.next(cron, after).getTime();
  if (!Number.isFinite(next) || next <= after) throw new Error("Cron did not advance");
  return next;
}

function hasShortCompatibleGap(cron: Cron.Cron, transition: SpringTransition): boolean {
  const { time, deltaMs, offsetAfterMs } = transition;
  const offsetBeforeMs = offsetAfterMs - deltaMs;
  const gapStart = time + offsetBeforeMs;
  const gapEnd = time + offsetAfterMs;
  if (nextCronMillis(cron, gapStart - 1) >= gapEnd) return false;

  // Compatible resolution moves missing wall times forward. Check the projected slots
  // alongside ordinary slots, independently of how Cron.next skips through the gap.
  const projected = new Set<number>();
  const end = gapEnd + deltaMs + MIN_GAP_MS;
  for (
    let wall = nextCronMillis(cron, gapStart - MIN_GAP_MS);
    wall < end;
    wall = nextCronMillis(cron, wall)
  ) {
    projected.add(wall - (wall < gapEnd ? offsetBeforeMs : offsetAfterMs));
  }
  return hasShortGap(
    [...projected].toSorted((a, b) => a - b),
    MIN_GAP_MS,
  );
}

function checkCron(cron: Cron.Cron, zone: DateTime.TimeZone, baseYear: number): Cron.Cron | string {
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
  const start = DateTime.makeZonedUnsafe("2000-01-01T00:00:00Z", { timeZone: UTC });
  const end = DateTime.makeZonedUnsafe("2028-01-01T00:00:00Z", { timeZone: UTC });
  const calendarCron = Cron.make({ ...cron, tz: UTC });
  const time = { hours: firstHour, minutes: firstMinute };
  let reachable = false;
  let previousMatch = false;
  for (
    let day = start;
    DateTime.toEpochMillis(day) <= DateTime.toEpochMillis(end);
    day = DateTime.add(day, { days: 1 })
  ) {
    const matches = Cron.match(calendarCron, DateTime.add(day, time));
    if (matches && previousMatch) return CRON_INTERVAL_ERROR;
    if (matches) {
      reachable = true;
      if (!checkMidnight) break;
    }
    previousMatch = matches;
  }
  if (!reachable) return "Give --cron an expression that can run.";

  try {
    for (const transition of springForwardTimes(zone, baseYear)) {
      const { time, deltaMs } = transition;
      let previous = nextCronMillis(cron, time - MIN_GAP_MS);
      while (previous < time + deltaMs) {
        const next = nextCronMillis(cron, previous);
        if (next - previous < MIN_GAP_MS) return CRON_INTERVAL_ERROR;
        previous = next;
      }
      if (hasShortCompatibleGap(calendarCron, transition)) return CRON_INTERVAL_ERROR;
    }
  } catch {
    return "Give --cron an expression that can run.";
  }
  return cron;
}

function parseCronSchedule(
  value: string,
  zone: DateTime.TimeZone,
  baseYear: number,
): RoutineSchedule | string {
  const expression = value.trim().replace(/\s+/g, " ");
  const cron = validateCron(expression, zone, baseYear);
  return typeof cron === "string" ? cron : { type: "cron", expression };
}

/** The first due time strictly after `from`. */
export function nextDueAt(
  schedule: RoutineSchedule,
  from: DateTime.Zoned,
): DateTime.DateTime | null {
  if (schedule.type === "cron") {
    try {
      const expression = schedule.expression.trim().replace(/\s+/g, " ");
      const cron = validateCron(expression, from.zone, DateTime.getPart(from, "year"));
      return typeof cron === "string" ? null : DateTime.makeUnsafe(Cron.next(cron, from));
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

export function parseSchedule(
  flags: ReadonlyMap<string, string>,
  zone: DateTime.TimeZone = DateTime.zoneMakeLocal(),
  baseYear = DateTime.getPart(DateTime.setZone(DateTime.nowUnsafe(), zone), "year"),
): RoutineSchedule | string {
  const daily = flags.get("daily");
  const every = flags.get("every");
  const cron = flags.get("cron");
  if (["daily", "every", "cron"].filter((flag) => flags.has(flag)).length > 1) {
    return "Choose only one of --daily, --every, or --cron.";
  }
  if (flags.has("weekdays") && daily === undefined) return "Use --weekdays with --daily.";
  if (cron !== undefined) return parseCronSchedule(cron, zone, baseYear);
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
    if (minutes > MAX_ROUTINE_INTERVAL_MINUTES) {
      return `Give --every no more than ${MAX_ROUTINE_INTERVAL_MINUTES} minutes.`;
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
      return schedule.expression.trim() === "" ? "invalid schedule" : `cron ${schedule.expression}`;
    case "daily": {
      const days = schedule.weekdays;
      if (!days || days.length === 0 || days.length === 7) return `daily ${schedule.time}`;
      return `${days.map((day) => DAY_NAMES[day]).join(",")} ${schedule.time}`;
    }
  }
}
