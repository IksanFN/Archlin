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
