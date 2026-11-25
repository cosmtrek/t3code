import { formatUpcomingTimestamp } from "../../timestampFormat";

export function formatBotRoutineTime(iso: string, now = Date.now(), timeZone?: string): string {
  return formatUpcomingTimestamp(iso, "24-hour", now, timeZone);
}
