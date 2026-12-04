import { sql } from 'kysely';
import type { Migration } from 'kysely/migration';

// The idempotency keys and the capture's origin never change after insert, so the app may write only the state columns
// and the content that triage clears.
const STATEMENTS = [
  `REVOKE UPDATE ON public.inbox_items FROM cortex_app`,
  `GRANT UPDATE (status, snoozed_until, discarded_at, triaged_at, result_entity_id, source_label, raw_text, url, parsed)
     ON public.inbox_items TO cortex_app`,
];

export const inboxUpdateColumnsMigration: Migration = {
  async up(db) {
    for (const statement of STATEMENTS) {
      await sql.raw(statement).execute(db);
    }
  },
};
