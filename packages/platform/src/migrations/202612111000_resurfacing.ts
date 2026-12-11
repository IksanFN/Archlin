import { sql } from 'kysely';
import type { Migration } from 'kysely/migration';

// Static statements only.
const OWNER = `nullif(current_setting('app.owner_id', true), '')::uuid`;

// One schedule per entity and origin; the checks keep each mode from carrying another mode's state.
const STATEMENTS = [
  `CREATE TABLE public.review_schedules (
    id uuid PRIMARY KEY,
    owner_id uuid NOT NULL REFERENCES public.users (id) ON DELETE CASCADE,
    entity_id uuid NOT NULL,
    origin text NOT NULL CHECK (origin IN ('manual', 'rediscover_mute') OR origin ~ '^field:[a-z][a-z0-9_]{0,63}$'),
    mode text NOT NULL CHECK (mode IN ('daily', 'spaced', 'once')),
    step int NOT NULL DEFAULT 0 CHECK (step BETWEEN 0 AND 7),
    due_on date NOT NULL,
    remind_at_time time,
    acknowledged_on date,
    last_reviewed_at timestamptz,
    notify boolean NOT NULL DEFAULT true,
    status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'done')),
    created_at timestamptz NOT NULL,
    updated_at timestamptz NOT NULL,
    CONSTRAINT review_schedules_owner_id_uk UNIQUE (owner_id, id),
    CONSTRAINT review_schedules_entity_origin_uk UNIQUE (owner_id, entity_id, origin),
    CONSTRAINT review_schedules_entity_fk FOREIGN KEY (owner_id, entity_id)
      REFERENCES public.entities (owner_id, id) ON DELETE CASCADE,
    CONSTRAINT review_schedules_field_once CHECK (origin NOT LIKE 'field:%' OR mode = 'once'),
    CONSTRAINT review_schedules_time_once CHECK (remind_at_time IS NULL OR mode = 'once'),
    CONSTRAINT review_schedules_ack_daily CHECK (acknowledged_on IS NULL OR mode = 'daily'),
    CONSTRAINT review_schedules_step_spaced CHECK (mode = 'spaced' OR step = 0),
    CONSTRAINT review_schedules_mute_shape CHECK (origin <> 'rediscover_mute' OR (mode = 'once' AND status = 'done' AND NOT notify))
  )`,
  `CREATE INDEX review_schedules_due_idx ON public.review_schedules (owner_id, due_on) WHERE status = 'active'`,

  // The primary key makes a repeated action on one occurrence a no-op.
  `CREATE TABLE public.briefing_actions (
    owner_id uuid NOT NULL REFERENCES public.users (id) ON DELETE CASCADE,
    day date NOT NULL,
    item_key text NOT NULL CHECK (item_key ~ '^[a-z][a-zA-Z0-9]*:[A-Za-z0-9:_-]{1,150}$'),
    strategy_id text NOT NULL CHECK (char_length(strategy_id) <= 65),
    action_id text NOT NULL CHECK (action_id ~ '^[a-z][a-zA-Z0-9]{0,31}$'),
    entity_id uuid,
    acted_at timestamptz NOT NULL,
    PRIMARY KEY (owner_id, day, item_key),
    CONSTRAINT briefing_actions_entity_fk FOREIGN KEY (owner_id, entity_id)
      REFERENCES public.entities (owner_id, id) ON DELETE CASCADE
  )`,
  `CREATE INDEX briefing_actions_entity_idx ON public.briefing_actions (owner_id, entity_id) WHERE entity_id IS NOT NULL`,

  ...['review_schedules', 'briefing_actions'].flatMap((table) => [
    `ALTER TABLE public.${table} ENABLE ROW LEVEL SECURITY`,
    `CREATE POLICY ${table}_owner ON public.${table} FOR ALL TO cortex_app
       USING (owner_id = ${OWNER}) WITH CHECK (owner_id = ${OWNER})`,
  ]),

  `GRANT SELECT, INSERT, UPDATE, DELETE ON public.review_schedules TO cortex_app`,
  `GRANT SELECT, INSERT, DELETE ON public.briefing_actions TO cortex_app`,
];

export const resurfacingMigration: Migration = {
  async up(db) {
    for (const statement of STATEMENTS) {
      await sql.raw(statement).execute(db);
    }
  },
};
