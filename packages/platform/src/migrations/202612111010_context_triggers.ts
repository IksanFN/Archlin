import { sql } from 'kysely';
import type { Migration } from 'kysely/migration';

// Static statements only.
const OWNER = `nullif(current_setting('app.owner_id', true), '')::uuid`;

// The value points at an entity, a tag or a space by type, so it has no foreign key; ids are stored lowercase.
const STATEMENTS = [
  `CREATE TABLE public.context_triggers (
    id uuid PRIMARY KEY,
    owner_id uuid NOT NULL REFERENCES public.users (id) ON DELETE CASCADE,
    entity_id uuid NOT NULL,
    trigger_type text NOT NULL CHECK (trigger_type IN ('entity', 'tag', 'space', 'keyword')),
    trigger_value text NOT NULL CHECK (char_length(trigger_value) BETWEEN 1 AND 100),
    severity text NOT NULL CHECK (severity IN ('info', 'warning')),
    message text CHECK (char_length(message) BETWEEN 1 AND 200),
    created_at timestamptz NOT NULL,
    CONSTRAINT context_triggers_owner_id_uk UNIQUE (owner_id, id),
    CONSTRAINT context_triggers_rule_uk UNIQUE (owner_id, entity_id, trigger_type, trigger_value),
    CONSTRAINT context_triggers_entity_fk FOREIGN KEY (owner_id, entity_id)
      REFERENCES public.entities (owner_id, id) ON DELETE CASCADE,
    CONSTRAINT context_triggers_id_value CHECK (trigger_type = 'keyword'
      OR trigger_value ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$')
  )`,
  `CREATE INDEX context_triggers_lookup_idx ON public.context_triggers (owner_id, trigger_type, trigger_value)`,

  `ALTER TABLE public.context_triggers ENABLE ROW LEVEL SECURITY`,
  `CREATE POLICY context_triggers_owner ON public.context_triggers FOR ALL TO cortex_app
     USING (owner_id = ${OWNER}) WITH CHECK (owner_id = ${OWNER})`,
  `GRANT SELECT, INSERT, DELETE ON public.context_triggers TO cortex_app`,
];

export const contextTriggersMigration: Migration = {
  async up(db) {
    for (const statement of STATEMENTS) {
      await sql.raw(statement).execute(db);
    }
  },
};
