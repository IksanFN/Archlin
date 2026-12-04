import { sql } from 'kysely';
import type { Migration } from 'kysely/migration';

// Static statements only. Neither table has an owner: they describe the installation, not anyone's data.
const STATEMENTS = [
  `CREATE TABLE public.worker_status (
    id text PRIMARY KEY CHECK (id = 'worker'),
    started_at timestamptz NOT NULL,
    seen_at timestamptz NOT NULL,
    embedding_status text NOT NULL CHECK (embedding_status IN ('idle', 'loading', 'ready', 'error', 'off')),
    model_key text CHECK (char_length(model_key) <= 120)
  )`,
  `GRANT SELECT, INSERT, UPDATE ON public.worker_status TO cortex_app`,

  // Only the backup service records a run, so the app cannot claim a backup that never happened.
  `CREATE TABLE public.backup_runs (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    finished_at timestamptz NOT NULL,
    size_bytes bigint NOT NULL CHECK (size_bytes > 0)
  )`,
  `CREATE INDEX backup_runs_finished_idx ON public.backup_runs (finished_at DESC)`,
  `GRANT SELECT ON public.backup_runs TO cortex_app`,
  `GRANT INSERT ON public.backup_runs TO cortex_backup`,

  `ALTER TABLE public.outbox_deliveries
    DROP CONSTRAINT outbox_deliveries_status_check,
    ADD CONSTRAINT outbox_deliveries_status_check CHECK (status IN ('ready', 'enqueued', 'completed', 'blocked', 'dismissed'))`,
];

export const systemStatusMigration: Migration = {
  async up(db) {
    for (const statement of STATEMENTS) {
      await sql.raw(statement).execute(db);
    }
  },
};
