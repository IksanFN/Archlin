import type { Generated } from 'kysely';

// Select every date column as ::text: pg hands a bare date back as midnight in the process zone.
export interface ReviewSchedulesTable {
  id: string;
  owner_id: string;
  entity_id: string;
  origin: 'manual' | 'rediscover_mute' | `field:${string}`;
  mode: 'daily' | 'spaced' | 'once';
  step: Generated<number>;
  due_on: string;
  // 'HH:MM:SS' as read.
  remind_at_time: string | null;
  acknowledged_on: string | null;
  last_reviewed_at: Date | null;
  notify: Generated<boolean>;
  status: Generated<'active' | 'done'>;
  created_at: Date;
  updated_at: Date;
}

export interface BriefingActionsTable {
  owner_id: string;
  day: string;
  item_key: string;
  strategy_id: string;
  action_id: string;
  entity_id: string | null;
  acted_at: Date;
}

export interface ResurfacingDatabase {
  review_schedules: ReviewSchedulesTable;
  briefing_actions: BriefingActionsTable;
}
