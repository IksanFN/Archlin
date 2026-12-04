import { sql } from 'kysely';
import type { Migration } from 'kysely/migration';

const PLAIN = `'{"format":"plain"}'::jsonb`;

// Once triaged, the content lives in the note it became; the row keeps only the keys that answer a late retry.
const STATEMENTS = [
  `UPDATE public.inbox_items SET raw_text = '', url = NULL, source_label = NULL, parsed = ${PLAIN} WHERE status = 'triaged'`,
  `ALTER TABLE public.inbox_items ADD CONSTRAINT inbox_items_triaged_cleared CHECK (
     status <> 'triaged' OR (raw_text = '' AND url IS NULL AND source_label IS NULL AND parsed = ${PLAIN})
   )`,
];

export const inboxTriagedClearedMigration: Migration = {
  async up(db) {
    for (const statement of STATEMENTS) {
      await sql.raw(statement).execute(db);
    }
  },
};
