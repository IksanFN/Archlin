// Dates are 'YYYY-MM-DD' and times 'HH:MM' in the owner's zone. Intl only, because the browser runs this too.
import type { QuietHours } from './resurfacing';

const SECOND_MS = 1_000;
const DAY_MS = 86_400_000;

// Building a formatter costs far more than using one, and a run only ever sees a few zones.
const formatters = new Map<string, Intl.DateTimeFormat>();

function formatterFor(timeZone: string): Intl.DateTimeFormat {
  let formatter = formatters.get(timeZone);
  if (formatter === undefined) {
    formatter = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
    formatters.set(timeZone, formatter);
  }
  return formatter;
}

// The zone's wall clock at `instant`, expressed as if it were UTC.
function wallClock(instant: number, timeZone: string): number {
  const parts: Partial<Record<Intl.DateTimeFormatPartTypes, number>> = {};
  for (const { type, value } of formatterFor(timeZone).formatToParts(instant)) parts[type] = Number(value);
  const { year = 0, month = 1, day = 1, hour = 0, minute = 0, second = 0 } = parts;
  return Date.UTC(year, month - 1, day, hour, minute, second);
}

const offsetAt = (instant: number, timeZone: string): number =>
  wallClock(instant, timeZone) - Math.floor(instant / SECOND_MS) * SECOND_MS;

const isoOf = (instant: number): string => new Date(instant).toISOString();

export function localDate(at: Date, timeZone: string): string {
  return isoOf(wallClock(at.getTime(), timeZone)).slice(0, 10);
}

export function localTime(at: Date, timeZone: string): string {
  return isoOf(wallClock(at.getTime(), timeZone)).slice(11, 16);
}

// Postgres returns a time column as 'HH:MM:SS'.
export function normalizeTime(value: string): string {
  return value.slice(0, 5);
}

export function addDays(day: string, days: number): string {
  return isoOf(Date.parse(day) + days * DAY_MS).slice(0, 10);
}

export function daysBetween(from: string, to: string): number {
  return (Date.parse(to) - Date.parse(from)) / DAY_MS;
}

export function isWeekend(day: string): boolean {
  const weekday = new Date(day).getUTCDay();
  return weekday === 0 || weekday === 6;
}

// Every instant showing that wall time, earliest first: two when clocks go back. A skipped time yields the jump itself.
function instantsAt(day: string, time: string, timeZone: string): [number, ...number[]] {
  const wall = Date.parse(`${day}T${time}:00Z`);
  const before = offsetAt(wall - DAY_MS, timeZone);
  const after = offsetAt(wall + DAY_MS, timeZone);
  const [first, ...rest] = [wall - before, wall - after]
    .filter((instant, index, all) => all.indexOf(instant) === index && instant + offsetAt(instant, timeZone) === wall)
    .sort((a, b) => a - b);
  if (first !== undefined) return [first, ...rest];

  // Bisect to the second: some old offsets are not whole minutes, and a coarser step could stop making progress.
  let low = wall - after;
  let high = wall - before;
  while (high - low > SECOND_MS) {
    const middle = low + Math.floor((high - low) / (2 * SECOND_MS)) * SECOND_MS;
    if (offsetAt(middle, timeZone) === before) low = middle;
    else high = middle;
  }
  return [high];
}

// An ambiguous wall time (DST fall-back) takes the earlier instant; a missing one moves to the first valid minute.
export function zonedInstant(day: string, time: string, timeZone: string): Date {
  return new Date(instantsAt(day, time, timeZone)[0]);
}

export function isQuiet(time: string, { start, end }: QuietHours): boolean {
  if (start === end) return false;
  return start < end ? time >= start && time < end : time >= start || time < end;
}

export function quietDeferral(at: Date, timeZone: string, quiet: QuietHours): Date {
  const time = localTime(at, timeZone);
  if (!isQuiet(time, quiet)) return at;
  const today = localDate(at, timeZone);
  const endDay = time < quiet.end ? today : addDays(today, 1);
  // The first end still ahead: in a repeated hour the earlier one may already be past.
  const instants = instantsAt(endDay, quiet.end, timeZone);
  return new Date(instants.find((instant) => instant > at.getTime()) ?? instants[0]);
}
