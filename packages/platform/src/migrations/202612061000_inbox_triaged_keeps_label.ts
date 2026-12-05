import { sql } from 'kysely';
import type { Migration } from 'kysely/migration';

const PLAIN = `'{"format":"plain"}'::jsonb`;

// The source suggestions read past labels from inbox rows, so a triaged row keeps its label; labels cleared before stay lost.
const STATEMENTS = [
  `ALTER TABLE public.inbox_items DROP CONSTRAINT inbox_items_triaged_cleared`,
  `ALTER TABLE public.inbox_items ADD CONSTRAINT inbox_items_triaged_cleared CHECK (
     status <> 'triaged' OR (raw_text = '' AND url IS NULL AND parsed = ${PLAIN})
   )`,
];

export const inboxTriagedKeepsLabelMigration: Migration = {
  async up(db) {
    for (const statement of STATEMENTS) {
      await sql.raw(statement).execute(db);
    }
  },
};
