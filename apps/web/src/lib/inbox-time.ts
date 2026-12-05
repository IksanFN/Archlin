import { DISCARD_RETENTION_DAYS, INBOX_AGING_DAYS } from '@archlin/platform/contracts';
import type { ParsedCapture } from '@archlin/platform/contracts';
import { messages } from '../i18n/id';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

export function ageLabel(createdAt: string, now: Date): string {
  const copy = messages.inbox.age;
  // A server clock slightly ahead of the browser must not print a negative age.
  const elapsed = Math.max(0, now.getTime() - Date.parse(createdAt));
  if (elapsed < MINUTE) return copy.now;
  if (elapsed < HOUR) return copy.minutes(Math.floor(elapsed / MINUTE));
  if (elapsed < DAY) return copy.hours(Math.floor(elapsed / HOUR));
  return copy.days(Math.floor(elapsed / DAY));
}

// Matches the server badge, which counts items created before now minus seven days.
export function isAging(createdAt: string, now: Date): boolean {
  return Date.parse(createdAt) < now.getTime() - INBOX_AGING_DAYS * DAY;
}

export function purgeCountdownDays(discardedAt: string, now: Date): number {
  return Math.max(0, Math.floor((Date.parse(discardedAt) + DISCARD_RETENTION_DAYS * DAY - now.getTime()) / DAY));
}

// 'YYYY-MM-DD' of an instant on the owner's wall clock.
function localDay(at: Date, timeZone: string): string {
  return new Intl.DateTimeFormat('en-CA', { year: 'numeric', month: '2-digit', day: '2-digit', timeZone }).format(at);
}

const dayStart = (day: string): number => Date.parse(`${day}T00:00:00Z`);

export function dayAfter(now: Date, timeZone: string): string {
  return new Date(dayStart(localDay(now, timeZone)) + DAY).toISOString().slice(0, 10);
}

export function snoozedUntilLabel(snoozedUntil: string, now: Date, timeZone: string): string {
  const at = new Date(snoozedUntil);
  const wake = localDay(at, timeZone);
  const today = localDay(now, timeZone);
  const ahead = Math.round((dayStart(wake) - dayStart(today)) / DAY);
  const time = new Intl.DateTimeFormat('id-ID', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone }).format(at);
  return `${dayName(at, ahead, wake.slice(0, 4) !== today.slice(0, 4), timeZone)}, ${time}`;
}

function dayName(at: Date, ahead: number, otherYear: boolean, timeZone: string): string {
  if (ahead === 0) return messages.inbox.wakeDay.today;
  if (ahead === 1) return messages.inbox.wakeDay.tomorrow;
  if (ahead > 1 && ahead < 7) return new Intl.DateTimeFormat('id-ID', { weekday: 'long', timeZone }).format(at);
  return new Intl.DateTimeFormat('id-ID', { day: 'numeric', month: 'short', year: otherYear ? 'numeric' : undefined, timeZone }).format(at);
}

export function firstMessageMeta(parsed: ParsedCapture): { sender: string; sentAt: string | null } | null {
  const first = parsed.format === 'whatsapp' ? parsed.messages[0] : undefined;
  return first === undefined ? null : { sender: first.sender, sentAt: first.sentAt };
}

// One copied message reads better without the prefix its header already shows; several keep their senders.
export function messageBody(rawText: string, parsed: ParsedCapture): string {
  const only = parsed.format === 'whatsapp' && parsed.messages.length === 1 ? parsed.messages[0] : undefined;
  return only === undefined ? rawText : only.text;
}

// 'YYYY-MM-DDTHH:mm' as the phone wrote it, with no zone, so it is cut apart instead of read into a Date.
export function formatSentTime(sentAt: string): string {
  return sentAt.slice(11, 16).replace(':', '.');
}

export function formatSentDateTime(sentAt: string): string {
  const [year, month, day] = sentAt.slice(0, 10).split('-');
  return `${Number(day)}/${Number(month)}/${(year ?? '').slice(2)} ${formatSentTime(sentAt)}`;
}
