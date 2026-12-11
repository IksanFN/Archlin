import { z } from 'zod';

// Days until the next review after each rung of the spaced ladder.
export const REVIEW_LADDER_DAYS = [1, 3, 7, 14, 30, 60, 120, 180] as const;
export const REVIEW_MAX_STEP = REVIEW_LADDER_DAYS.length - 1;
export const REDISCOVER_LIMIT = 3;
export const REDISCOVER_IDLE_DAYS = 60;
export const REDISCOVER_MUTE_DAYS = 90;
export const REDISCOVER_MIN_BACKLINKS = 3;
export const BRIEFING_STRATEGY_TIMEOUT_MS = 2_000;

export type ReviewGrade = 'remember' | 'fuzzy' | 'forgot';

export interface QuietHours {
  // 'HH:MM'
  readonly start: string;
  readonly end: string;
}

export const REMINDER_MAX_DAYS_AHEAD = 3650;

export type ScheduleMode = 'daily' | 'spaced' | 'once';
export type ReminderChoice = ScheduleMode | 'none';

export const isoDateSchema = z.iso.date();
export const timeOfDaySchema = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);

const entityId = z.uuid();

export const setReminderInputSchema = z.discriminatedUnion('choice', [
  z.strictObject({ entityId, choice: z.literal('daily') }),
  z.strictObject({ entityId, choice: z.literal('spaced') }),
  z.strictObject({ entityId, choice: z.literal('once'), date: isoDateSchema, time: timeOfDaySchema.nullable() }),
  z.strictObject({ entityId, choice: z.literal('none') }),
]);
export type SetReminderInput = z.infer<typeof setReminderInputSchema>;

export const entitySchedulesInputSchema = z.strictObject({ entityId });

export interface ScheduleView {
  id: string;
  // 'manual' or 'field:<key>'.
  origin: string;
  mode: ScheduleMode;
  step: number;
  dueOn: string;
  remindAt: string | null;
  acknowledgedOn: string | null;
  lastReviewedAt: string | null;
  status: 'active' | 'done';
}

export interface FieldReminderPlan {
  // The value changed: (re)activate at dueOn.
  readonly set: readonly { key: string; dueOn: string }[];
  // Insert when missing, never touch an existing row.
  readonly ensure: readonly { key: string; dueOn: string }[];
  readonly remove: readonly string[];
  // Non-null on a type change: the field keys still allowed to keep a schedule.
  readonly keepOnly: readonly string[] | null;
}
