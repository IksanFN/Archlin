import { CONTRIBUTION_ID_PATTERN, SURFACE_ACTION_ID_PATTERN, SURFACE_KEY_PATTERN } from '@archlin/kernel';
import type { SurfaceAction } from '@archlin/kernel';
import { z } from 'zod';
import type { RecentEntity } from './tree';

// Days until the next review after each rung of the spaced ladder.
export const REVIEW_LADDER_DAYS = [1, 3, 7, 14, 30, 60, 120, 180] as const;
export const REVIEW_MAX_STEP = REVIEW_LADDER_DAYS.length - 1;
export const REDISCOVER_LIMIT = 3;
export const REDISCOVER_IDLE_DAYS = 60;
export const REDISCOVER_MUTE_DAYS = 90;
export const REDISCOVER_MIN_BACKLINKS = 3;
export const BRIEFING_STRATEGY_TIMEOUT_MS = 2_000;

// The web places Inbox and rediscovery apart, so both sides read the same ids.
export const PLATFORM_SECTION_IDS = {
  reminders: 'platform.reminders',
  pinned: 'platform.pinned',
  review: 'platform.review',
  inbox: 'platform.inbox',
  rediscover: 'platform.rediscover',
} as const;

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

export const briefingActInputSchema = z.strictObject({
  strategyId: z.string().regex(CONTRIBUTION_ID_PATTERN),
  itemKey: z.string().max(200).regex(SURFACE_KEY_PATTERN),
  actionId: z.string().regex(SURFACE_ACTION_ID_PATTERN),
});
export type BriefingActInput = z.infer<typeof briefingActInputSchema>;

export interface BriefingActResult {
  status: 'done' | 'already_done' | 'gone';
}

export interface BriefingEntityView {
  id: string;
  kind: string;
  title: string;
  icon: string | null;
  spaceSlug: string;
  spaceName: string;
  summary: string | null;
}

export interface BriefingEntry {
  key: string;
  strategyId: string;
  section: string;
  reason: string;
  // Reasons of the other items about the same page.
  alsoReasons: string[];
  priority: number;
  actions: SurfaceAction[];
  count: number;
  entity: BriefingEntityView | null;
}

export interface BriefingSectionView {
  id: string;
  label: string;
  // The short word the digest and the summary line use.
  summaryLabel: string;
  icon: string;
  order: number;
  failed: boolean;
  count: number;
}

export interface Briefing {
  today: string;
  timezone: string;
  entries: BriefingEntry[];
  sections: BriefingSectionView[];
  doneToday: number;
  // Filled only once nothing but rediscovery is left.
  recent: RecentEntity[];
  digestTime: string;
  skipWeekends: boolean;
  nextDueOn: string | null;
}

export interface BriefingBadge {
  remaining: number;
}

export interface DigestCounts {
  total: number;
  sections: { sectionId: string; label: string; count: number }[];
}
