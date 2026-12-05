import { sql } from 'kysely';
import type { Migration } from 'kysely/migration';

// Every deleted entity runs ON DELETE SET NULL against inbox_items; without this index each one scans the whole inbox.
const STATEMENTS = [
  `CREATE INDEX inbox_items_result_idx ON public.inbox_items (owner_id, result_entity_id)
     WHERE result_entity_id IS NOT NULL`,
];

export const inboxResultIndexMigration: Migration = {
  async up(db) {
    for (const statement of STATEMENTS) {
      await sql.raw(statement).execute(db);
    }
  },
};
