import { ValidationError } from '@archlin/kernel';

export type SnoozeChoice = { preset: 'tomorrow' | 'next_monday' } | { date: string };

export const SNOOZE_LOCAL_TIME = '08:00';

const MONDAY = 1;

// Calendar arithmetic only, on 'YYYY-MM-DD' strings. The owner's time zone is applied by the database.
function addDays(date: Date, days: number): string {
  return new Date(date.getTime() + days * 86_400_000).toISOString().slice(0, 10);
}

export function snoozeDate(today: string, choice: SnoozeChoice): string {
  if ('date' in choice) {
    if (choice.date <= today) throw new ValidationError('snooze_in_past', 'Tanggal tunda harus setelah hari ini');
    return choice.date;
  }
  const start = new Date(`${today}T00:00:00Z`);
  if (choice.preset === 'tomorrow') return addDays(start, 1);
  // The first Monday strictly after today, so snoozing on a Monday waits a full week.
  return addDays(start, ((MONDAY + 7 - start.getUTCDay()) % 7) || 7);
}
