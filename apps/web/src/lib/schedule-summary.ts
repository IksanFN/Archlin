import type { ReminderChoice, ScheduleView } from '@archlin/platform/contracts';
import { messages } from '../i18n/id';

const copy = messages.reminders;

const activeManual = (schedules: readonly ScheduleView[]): ScheduleView | undefined =>
  schedules.find((schedule) => schedule.origin === 'manual' && schedule.status === 'active');

export function manualChoice(schedules: readonly ScheduleView[]): ReminderChoice {
  return activeManual(schedules)?.mode ?? 'none';
}

// A calendar day has no zone of its own, so it is formatted as UTC to keep the same day.
function shortDay(day: string, today: string): string {
  return new Intl.DateTimeFormat('id-ID', {
    day: 'numeric',
    month: 'short',
    year: day.slice(0, 4) === today.slice(0, 4) ? undefined : 'numeric',
    timeZone: 'UTC',
  }).format(new Date(`${day}T00:00:00Z`));
}

export function scheduleMeta(schedules: readonly ScheduleView[], today: string): string | null {
  const manual = activeManual(schedules);
  if (manual === undefined) return null;
  if (manual.mode === 'daily') return copy.daily;
  if (manual.mode === 'spaced') {
    return copy.spacedNext(manual.dueOn <= today ? messages.today.whenToday : shortDay(manual.dueOn, today));
  }
  const on = shortDay(manual.dueOn, today);
  return copy.onceOn(manual.remindAt === null ? on : `${on}, ${manual.remindAt.replace(':', '.')}`);
}

// The date is when the reminder fires, which a field with days-before sets earlier than its own value.
export function fieldReminderLines(
  schedules: readonly ScheduleView[],
  fieldLabels: Readonly<Record<string, string>>,
  today: string,
): string[] {
  return schedules.flatMap((schedule) => {
    if (!schedule.origin.startsWith('field:') || schedule.status !== 'active') return [];
    const label = fieldLabels[schedule.origin.slice('field:'.length)];
    return label === undefined ? [] : [copy.fieldLine(label, shortDay(schedule.dueOn, today))];
  });
}

export function timeZoneLabel(timeZone: string, at: Date): string {
  const short = new Intl.DateTimeFormat('id-ID', { timeZone, timeZoneName: 'short' })
    .formatToParts(at)
    .find((part) => part.type === 'timeZoneName')?.value;
  return short === undefined ? timeZone : `${timeZone} (${short})`;
}
