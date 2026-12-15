import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { parseEnv } from 'node:util';
import { Client } from 'pg';

// Read from the file, not process.env: the web server inherits the runner environment, and it refuses to start with a
// migrator credential in it (spec 13.4 R04).
function migratorUrl(): string {
  const url = parseEnv(readFileSync('e2e/.env.e2e-runner', 'utf8')).MIGRATOR_DATABASE_URL;
  if (url === undefined) throw new Error('MIGRATOR_DATABASE_URL is missing from e2e/.env.e2e-runner');
  return url;
}

async function withClient<T>(run: (client: Client) => Promise<T>): Promise<T> {
  const client = new Client({ connectionString: migratorUrl() });
  await client.connect();
  try {
    return await run(client);
  } finally {
    await client.end();
  }
}

// Gives every spec a first-run install: no account, no sessions, no failed-login history, no worker/backup rows.
export async function resetAccount(): Promise<void> {
  await withClient((client) =>
    client.query('truncate public.users, public.auth_attempts, public.worker_status, public.backup_runs restart identity cascade'),
  );
}

export async function userCount(): Promise<number> {
  return withClient(async (client) => {
    const result = await client.query<{ count: string }>('select count(*) from public.users');
    return Number(result.rows[0]?.count ?? 0);
  });
}

export async function viewCount(entityId: string): Promise<number> {
  return withClient(async (client) => {
    const result = await client.query<{ view_count: number }>('select view_count from public.entities where id = $1', [entityId]);
    return result.rows[0]?.view_count ?? 0;
  });
}

// Copies of the version a save lost, written before either side of a conflict is dropped.
export async function conflictCopies(entityId: string): Promise<{ title: string; contentText: string }[]> {
  return withClient(async (client) => {
    const result = await client.query<{ title: string; content_text: string }>(
      `select title, content_text from public.kb_page_versions where entity_id = $1 and reason = 'conflict' order by created_at`,
      [entityId],
    );
    return result.rows.map((row) => ({ title: row.title, contentText: row.content_text }));
  });
}

// The E2E server runs no worker, so a spec sets the outcome the worker would have written.
export async function setAttachmentExtraction(
  entityId: string,
  status: 'done' | 'no_text' | 'failed',
  error?: 'timeout' | 'crashed' | 'corrupt' | 'archive_limits' | 'blob_missing',
): Promise<void> {
  await withClient(async (client) => {
    const result = await client.query(
      `update public.kb_attachments
          set extraction_status = $2, extraction_error = $3, extraction_lease_until = null
        where entity_id = $1`,
      [entityId, status, status === 'failed' ? (error ?? 'timeout') : null],
    );
    if (result.rowCount !== 1) throw new Error(`no attachment ${entityId}`);
  });
}

export async function attachmentIdsOf(pageId: string): Promise<string[]> {
  return withClient(async (client) => {
    const result = await client.query<{ id: string }>(
      `select id from public.entities where parent_id = $1 and kind = 'kb.attachment' order by created_at`,
      [pageId],
    );
    return result.rows.map((row) => row.id);
  });
}

export async function versionReasons(entityId: string): Promise<string[]> {
  return withClient(async (client) => {
    const result = await client.query<{ reason: string }>(
      'select reason from public.kb_page_versions where entity_id = $1 order by created_at desc, id desc',
      [entityId],
    );
    return result.rows.map((row) => row.reason);
  });
}

export async function pageVersion(entityId: string): Promise<number> {
  return withClient(async (client) => {
    const result = await client.query<{ version: number }>('select version from public.kb_pages where entity_id = $1', [entityId]);
    const row = result.rows[0];
    if (row === undefined) throw new Error(`no kb page for entity ${entityId}`);
    return row.version;
  });
}

// The E2E server runs no worker, so a spec seeds the heartbeat row directly.
export async function setWorkerHeartbeat(opts: {
  secondsAgo: number;
  embedding: 'idle' | 'loading' | 'ready' | 'error' | 'off';
  modelKey?: string | null;
  now?: Date;
}): Promise<void> {
  const base = opts.now ?? new Date();
  const seenAt = new Date(base.getTime() - opts.secondsAgo * 1000);
  const startedAt = new Date(seenAt.getTime() - 60_000);
  await withClient((client) =>
    client.query(
      `insert into public.worker_status (id, started_at, seen_at, embedding_status, model_key)
       values ('worker', $1, $2, $3, $4)
       on conflict (id) do update
         set started_at = excluded.started_at,
             seen_at = excluded.seen_at,
             embedding_status = excluded.embedding_status,
             model_key = excluded.model_key`,
      [startedAt, seenAt, opts.embedding, opts.modelKey ?? null],
    ),
  );
}

export async function insertBlockedDelivery(opts?: {
  handlerId?: string;
  eventType?: string;
  errorCode?: string;
  attempts?: number;
  secondsAgo?: number;
  now?: Date;
}): Promise<{ eventId: string; handlerId: string }> {
  const base = opts?.now ?? new Date();
  const createdAt = new Date(base.getTime() - (opts?.secondsAgo ?? 3600) * 1000);
  const eventId = randomUUID();
  const aggregateId = randomUUID();
  const handlerId = opts?.handlerId ?? 'kb.attachmentExtraction';
  const eventType = opts?.eventType ?? 'kb.page.updated';
  const errorCode = opts?.errorCode ?? 'send_failed';
  const attempts = opts?.attempts ?? 10;

  return withClient(async (client) => {
    const owner = await client.query<{ id: string }>('select id from public.users limit 1');
    const ownerId = owner.rows[0]?.id;
    if (ownerId === undefined) throw new Error('no user exists to own a blocked delivery');
    await client.query(
      `insert into public.outbox_events (owner_id, event_id, type, schema_version, aggregate_id, aggregate_revision, occurred_at, payload)
       values ($1, $2, $3, 1, $4, 1, $5, '{}'::jsonb)`,
      [ownerId, eventId, eventType, aggregateId, createdAt],
    );
    await client.query(
      `insert into public.outbox_deliveries (owner_id, event_id, handler_id, status, attempts, next_attempt_at, last_error_code, created_at)
       values ($1, $2, $3, 'blocked', $4, $5, $6, $5)`,
      [ownerId, eventId, handlerId, attempts, createdAt, errorCode],
    );
    return { eventId, handlerId };
  });
}

export async function setEmbeddingFailed(
  entityId: string,
  opts?: { attempts?: number; secondsAgo?: number; now?: Date },
): Promise<void> {
  const base = opts?.now ?? new Date();
  const requestedAt = new Date(base.getTime() - (opts?.secondsAgo ?? 7200) * 1000);
  await withClient(async (client) => {
    const result = await client.query(
      `update public.search_documents
          set embed_error = 'provider_failed', embed_attempts = $2, embed_requested_at = $3
        where entity_id = $1`,
      [entityId, opts?.attempts ?? 3, requestedAt],
    );
    if (result.rowCount !== 1) throw new Error(`no search document for entity ${entityId}`);
  });
}

export async function insertBackupRun(opts: { secondsAgo: number; sizeBytes: number; now?: Date }): Promise<void> {
  const base = opts.now ?? new Date();
  const finishedAt = new Date(base.getTime() - opts.secondsAgo * 1000);
  await withClient((client) =>
    client.query('insert into public.backup_runs (finished_at, size_bytes) values ($1, $2)', [finishedAt, opts.sizeBytes]),
  );
}

export async function firstSearchableEntity(): Promise<{ entityId: string; title: string }> {
  return withClient(async (client) => {
    const result = await client.query<{ entity_id: string; title: string }>(
      `select d.entity_id, e.title
         from public.search_documents d
         inner join public.entities e on e.owner_id = d.owner_id and e.id = d.entity_id
        where e.deleted_at is null and e.title <> ''
        order by e.created_at
        limit 1`,
    );
    const row = result.rows[0];
    if (row === undefined) throw new Error('no searchable entity exists');
    return { entityId: row.entity_id, title: row.title };
  });
}

export async function inboxItems(): Promise<
  { id: string; sourceAdapter: string; sourceLabel: string | null; rawText: string; status: string; files: number }[]
> {
  return withClient(async (client) => {
    const result = await client.query<{
      id: string;
      source_adapter: string;
      source_label: string | null;
      raw_text: string;
      status: string;
      files: number;
    }>(
      `select i.id, i.source_adapter, i.source_label, i.raw_text, i.status, count(f.id)::int as files
         from public.inbox_items i
         left join public.inbox_item_files f on f.owner_id = i.owner_id and f.inbox_item_id = i.id
        group by i.id
        order by i.created_at, i.id`,
    );
    return result.rows.map((row) => ({
      id: row.id,
      sourceAdapter: row.source_adapter,
      sourceLabel: row.source_label,
      rawText: row.raw_text,
      status: row.status,
      files: row.files,
    }));
  });
}

// Writes rows straight into the Inbox, for list limits and ages that capturing one at a time cannot reach.
export async function insertInboxItems(
  count: number,
  opts: { ageDays?: number; label?: string | null; text?: string } = {},
): Promise<void> {
  const { ageDays = 0, label = 'Skrip uji', text = 'Tangkapan' } = opts;
  await withClient(async (client) => {
    const owner = await client.query<{ id: string }>('select id from public.users limit 1');
    const ownerId = owner.rows[0]?.id;
    if (ownerId === undefined) throw new Error('no user exists to own inbox items');
    await client.query(
      `insert into public.inbox_items (id, owner_id, source_adapter, source_label, raw_text, parsed, status, client_capture_id, request_hash, created_at)
       select gen_random_uuid(), $1, 'api', $3, $4 || ' ' || n, '{"format":"plain"}'::jsonb, 'new', gen_random_uuid(), repeat('0', 64),
              now() - make_interval(days => $5::int) - make_interval(secs => ($2 - n)::double precision)
         from generate_series(1, $2::int) as n`,
      [ownerId, count, label, text, ageDays],
    );
  });
}

// What a triage leaves behind (the content moves to the note), for screens that meet an item triaged elsewhere.
export async function markInboxItemTriaged(inboxItemId: string): Promise<void> {
  await withClient(async (client) => {
    const result = await client.query(
      `update public.inbox_items
          set status = 'triaged', triaged_at = now(), snoozed_until = null, discarded_at = null,
              raw_text = '', url = null, source_label = null, parsed = '{"format":"plain"}'::jsonb
        where id = $1`,
      [inboxItemId],
    );
    if (result.rowCount !== 1) throw new Error(`no inbox item ${inboxItemId}`);
  });
}

export async function pageCount(): Promise<number> {
  return withClient(async (client) => {
    const result = await client.query<{ count: number }>(`select count(*)::int as count from public.entities where kind = 'kb.page'`);
    return result.rows[0]?.count ?? 0;
  });
}

// Fills the owner's token list to the limit without twenty password confirmations.
export async function insertApiTokens(count: number): Promise<void> {
  await withClient(async (client) => {
    const owner = await client.query<{ id: string }>('select id from public.users limit 1');
    const ownerId = owner.rows[0]?.id;
    if (ownerId === undefined) throw new Error('no user exists to own api tokens');
    await client.query(
      `insert into public.api_tokens (id, owner_id, name, token_hash, scopes, created_at)
       select gen_random_uuid(), $1, 'Skrip ' || n, encode(sha256(convert_to(gen_random_uuid()::text, 'UTF8')), 'hex'), array['capture:write'], now()
         from generate_series(1, $2::int) as n`,
      [ownerId, count],
    );
  });
}

// Schedules go straight in, for due dates and ladder rungs a spec cannot reach through the screen in one sitting.
export async function insertSchedule(opts: {
  entityId: string;
  mode: 'daily' | 'spaced' | 'once';
  dueOn: string;
  origin?: string;
  remindAt?: string;
}): Promise<void> {
  const { entityId, mode, dueOn, origin = 'manual', remindAt = null } = opts;
  await withClient(async (client) => {
    const result = await client.query(
      `insert into public.review_schedules (id, owner_id, entity_id, origin, mode, due_on, remind_at_time, created_at, updated_at)
       select gen_random_uuid(), e.owner_id, e.id, $2, $3, $4, $5, now(), now() from public.entities e where e.id = $1
       on conflict (owner_id, entity_id, origin) do update
         set mode = excluded.mode, step = 0, due_on = excluded.due_on, remind_at_time = excluded.remind_at_time,
             last_reviewed_at = null, acknowledged_on = null, status = 'active'`,
      [entityId, origin, mode, dueOn, remindAt],
    );
    if (result.rowCount !== 1) throw new Error(`no entity ${entityId}`);
  });
}

// Makes a page look long unread, which is what Mungkin kamu lupa picks from.
export async function ageView(entityId: string, opts: { daysAgo: number; starred?: boolean }): Promise<void> {
  await withClient(async (client) => {
    const result = await client.query(
      `update public.entities
          set last_viewed_at = now() - make_interval(days => $2::int), created_at = now() - make_interval(days => $2::int),
              is_starred = $3
        where id = $1`,
      [entityId, opts.daysAgo, opts.starred ?? false],
    );
    if (result.rowCount !== 1) throw new Error(`no entity ${entityId}`);
  });
}

export async function scheduleStep(entityId: string, step?: number): Promise<number> {
  return withClient(async (client) => {
    const result = await client.query<{ step: number }>(
      step === undefined
        ? `select step from public.review_schedules where entity_id = $1 and origin = 'manual'`
        : `update public.review_schedules set step = ${Math.trunc(step)} where entity_id = $1 and origin = 'manual' returning step`,
      [entityId],
    );
    const row = result.rows[0];
    if (row === undefined) throw new Error(`no manual schedule for ${entityId}`);
    return row.step;
  });
}

export async function insertTrigger(
  entityId: string,
  rule: { type: 'entity' | 'tag' | 'space' | 'keyword'; value: string; severity?: 'info' | 'warning'; message?: string },
): Promise<void> {
  await withClient(async (client) => {
    const result = await client.query(
      `insert into public.context_triggers (id, owner_id, entity_id, trigger_type, trigger_value, severity, message, created_at)
       select gen_random_uuid(), e.owner_id, e.id, $2, $3, $4, $5, now() from public.entities e where e.id = $1`,
      [entityId, rule.type, rule.value, rule.severity ?? 'info', rule.message ?? null],
    );
    if (result.rowCount !== 1) throw new Error(`no entity ${entityId}`);
  });
}

export async function scheduleRows(
  entityId: string,
): Promise<{ origin: string; mode: string; step: number; dueOn: string; status: string }[]> {
  return withClient(async (client) => {
    const result = await client.query<{ origin: string; mode: string; step: number; dueOn: string; status: string }>(
      `select origin, mode, step, due_on::text as "dueOn", status from public.review_schedules
        where entity_id = $1 order by origin`,
      [entityId],
    );
    return result.rows;
  });
}

export async function deliveryRows(kind: 'digest' | 'reminder'): Promise<{ itemKey: string; channel: string; status: string }[]> {
  return withClient(async (client) => {
    const result = await client.query<{ itemKey: string; channel: string; status: string }>(
      `select i.item_key as "itemKey", d.channel, d.status
         from public.notification_intents i
         join public.delivery_log d on d.owner_id = i.owner_id and d.item_key = i.item_key
        where i.kind = $1
        order by i.item_key, d.channel, d.target_id`,
      [kind],
    );
    return result.rows;
  });
}

export async function setNotificationSettings(
  input: Partial<{ quietStart: string; quietEnd: string; skipWeekends: boolean }>,
): Promise<void> {
  await withClient(async (client) => {
    const result = await client.query(
      `update public.user_settings
          set quiet_start = coalesce($1::time, quiet_start), quiet_end = coalesce($2::time, quiet_end),
              skip_weekends = coalesce($3::boolean, skip_weekends)`,
      [input.quietStart ?? null, input.quietEnd ?? null, input.skipWeekends ?? null],
    );
    if (result.rowCount !== 1) throw new Error('expected exactly one settings row');
  });
}

// A second device the owner does not have a browser for, to tell "once per device" from "once".
export async function insertPushDevice(endpoint: string): Promise<void> {
  await withClient(async (client) => {
    const result = await client.query(
      `insert into public.push_subscriptions (id, owner_id, endpoint, p256dh, auth, created_at)
       select gen_random_uuid(), id, $1, repeat('A', 87), repeat('A', 22), now() from public.users`,
      [endpoint],
    );
    if (result.rowCount !== 1) throw new Error('expected exactly one account');
  });
}

// Fails the spaced review strategy for real: on Hari ini only that strategy reads last_reviewed_at.
export async function setReviewHistoryReadable(readable: boolean): Promise<void> {
  await withClient(async (client) => {
    if (readable) {
      await client.query('grant select on public.review_schedules to cortex_app');
      return;
    }
    await client.query('revoke select on public.review_schedules from cortex_app');
    await client.query(
      `grant select (id, owner_id, entity_id, origin, mode, step, due_on, remind_at_time, acknowledged_on, notify, status,
                     created_at, updated_at) on public.review_schedules to cortex_app`,
    );
  });
}
