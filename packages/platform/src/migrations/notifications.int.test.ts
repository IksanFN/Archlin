import { systemIds } from '@archlin/kernel';
import { createTwoOwnerDatabase } from '@archlin/testing/db';
import type { TestDbUrls } from '@archlin/testing/db';
import pg from 'pg';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';

type Query = (text: string, params?: unknown[]) => Promise<pg.QueryResult>;
type Row = Record<string, unknown>;

let urls: TestDbUrls;
let ownerA: string;
let ownerB: string;

async function run<T>(url: string, fn: (query: Query) => Promise<T>): Promise<T> {
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    return await fn((text, params) => client.query(text, params));
  } finally {
    await client.end();
  }
}

async function asApp<T>(ownerId: string | null, fn: (query: Query) => Promise<T>): Promise<T> {
  return run(urls.app, async (query) => {
    await query('BEGIN');
    try {
      if (ownerId !== null) await query(`select set_config('app.owner_id', $1, true)`, [ownerId]);
      const result = await fn(query);
      await query('COMMIT');
      return result;
    } catch (err) {
      await query('ROLLBACK');
      throw err;
    }
  });
}

const asMigrator = (text: string, params?: unknown[]) => run(urls.migrator, (q) => q(text, params));

// Runs as the migrator, which owns the tables, so only the constraint under test decides the outcome.
const insert = (table: string, row: Row) => {
  const columns = Object.keys(row);
  const slots = columns.map((_, index) => `$${index + 1}`);
  return asMigrator(`insert into public.${table} (${columns.join(', ')}) values (${slots.join(', ')})`, Object.values(row));
};

const insertIntent = (owner: string, values: Row = {}) =>
  insert('notification_intents', {
    owner_id: owner,
    item_key: 'digest:2026-12-11',
    kind: 'digest',
    title: 'Hari ini',
    body: '3 review',
    url: '/',
    ttl_seconds: 3600,
    deliver_after: new Date(),
    created_at: new Date(),
    ...values,
  });

const insertDelivery = (owner: string, values: Row = {}) =>
  insert('delivery_log', {
    id: systemIds.uuidv7(),
    owner_id: owner,
    item_key: 'digest:2026-12-11',
    channel: 'webpush',
    target_id: 'sub-1',
    status: 'pending',
    next_attempt_at: new Date(),
    created_at: new Date(),
    updated_at: new Date(),
    ...values,
  });

const insertSubscription = (owner: string, values: Row = {}) =>
  insert('push_subscriptions', {
    id: systemIds.uuidv7(),
    owner_id: owner,
    endpoint: 'https://fcm.googleapis.com/fcm/send/abc',
    p256dh: 'B'.repeat(87),
    auth: 'a'.repeat(22),
    created_at: new Date(),
    ...values,
  });

const TABLES = ['push_subscriptions', 'notification_intents', 'delivery_log'] as const;

beforeAll(async () => {
  ({ urls, ownerA, ownerB } = await createTwoOwnerDatabase());
});

beforeEach(async () => {
  await asMigrator(`truncate ${TABLES.map((t) => `public.${t}`).join(', ')}, public.worker_status`);
});

describe('notification intents', () => {
  it.each(['https://x.id', '//evil.id', '/\\evil.id', '/\t/evil.id', 'n/abc', '/n/abc?x=1', ''])(
    'refuses the url %j, which is not a plain local path',
    async (url) => {
      await expect(insertIntent(ownerA, { url })).rejects.toMatchObject({ constraint: 'notification_intents_url_check' });
    },
  );

  it.each(['/', '/n/019a0000-0000-7000-8000-000000000000', '/settings/notifications', '/settings/security'])(
    'accepts the url %s',
    async (url) => {
      await expect(insertIntent(ownerA, { url })).resolves.toBeDefined();
    },
  );

  it.each([
    ['a key that starts uppercase', { item_key: 'Digest:x' }, 'notification_intents_item_key_check'],
    ['a key without a value', { item_key: 'digest:' }, 'notification_intents_item_key_check'],
    ['an unknown kind', { kind: 'marketing' }, 'notification_intents_kind_check'],
    ['an empty title', { title: '' }, 'notification_intents_title_check'],
    ['a body over 200 characters', { body: 'a'.repeat(201) }, 'notification_intents_body_check'],
    ['a ttl under a minute', { ttl_seconds: 59 }, 'notification_intents_ttl_seconds_check'],
    ['a ttl over a day', { ttl_seconds: 86_401 }, 'notification_intents_ttl_seconds_check'],
  ])('refuses %s', async (_case, values, constraint) => {
    await expect(insertIntent(ownerA, values)).rejects.toMatchObject({ code: '23514', constraint });
  });

  it('keeps one intent per item key and owner', async () => {
    await insertIntent(ownerA);
    await expect(insertIntent(ownerA)).rejects.toMatchObject({ constraint: 'notification_intents_pkey' });
    await expect(insertIntent(ownerB)).resolves.toBeDefined();
  });

  it('cortex_app cannot reword an intent after it is made', async () => {
    await expect(asApp(ownerA, (q) => q(`update public.notification_intents set body = 'x'`))).rejects.toMatchObject({
      code: '42501',
    });
  });
});

describe('delivery log', () => {
  beforeEach(async () => {
    await insertIntent(ownerA);
  });

  it('allows one row per item, channel and target', async () => {
    await insertDelivery(ownerA);
    await expect(insertDelivery(ownerA)).rejects.toMatchObject({ code: '23505', constraint: 'delivery_log_target_uk' });
    await expect(insertDelivery(ownerA, { target_id: 'sub-2' })).resolves.toBeDefined();
    await expect(insertDelivery(ownerA, { channel: 'email' })).resolves.toBeDefined();
  });

  it.each([
    ['sending without a lease', { status: 'sending' }, 'delivery_log_lease_state'],
    ['a lease on a row nobody is sending', { lease_until: new Date() }, 'delivery_log_lease_state'],
    ['sent without sent_at', { status: 'sent' }, 'delivery_log_sent_state'],
    ['sent_at on a failure', { status: 'failed', sent_at: new Date() }, 'delivery_log_sent_state'],
    ['pending without a next attempt', { next_attempt_at: null }, 'delivery_log_pending_state'],
    ['a fifth attempt', { attempts: 5 }, 'delivery_log_attempts_check'],
    ['an unknown channel', { channel: 'sms' }, 'delivery_log_channel_check'],
    ['an unknown status', { status: 'queued' }, 'delivery_log_status_check'],
    ['an error that is a message instead of a code', { error: 'Connection refused' }, 'delivery_log_error_check'],
  ])('refuses %s', async (_case, values, constraint) => {
    await expect(insertDelivery(ownerA, values)).rejects.toMatchObject({ code: '23514', constraint });
  });

  it.each([
    ['sending with a lease', { status: 'sending', lease_until: new Date(), attempts: 1 }],
    ['sent', { status: 'sent', sent_at: new Date(), next_attempt_at: null, attempts: 1 }],
    ['a permanent failure', { status: 'failed', next_attempt_at: null, attempts: 4, error: 'timeout' }],
    ['an unknown outcome', { status: 'unknown', next_attempt_at: null, attempts: 1 }],
    ['a gone subscription', { status: 'gone', next_attempt_at: null, attempts: 1 }],
  ])('accepts %s', async (_case, values) => {
    await expect(insertDelivery(ownerA, values)).resolves.toBeDefined();
  });

  it('needs an intent of the same owner', async () => {
    await expect(insertDelivery(ownerA, { item_key: 'digest:2026-12-12' })).rejects.toMatchObject({
      constraint: 'delivery_log_intent_fk',
    });
    await expect(insertDelivery(ownerB)).rejects.toMatchObject({ constraint: 'delivery_log_intent_fk' });
  });

  it('loses its rows when the intent is deleted', async () => {
    await insertDelivery(ownerA);
    await asMigrator('delete from public.notification_intents');
    expect((await asMigrator('select 1 from public.delivery_log')).rowCount).toBe(0);
  });
});

describe('push subscriptions', () => {
  it.each([
    ['an http endpoint', { endpoint: 'http://fcm.googleapis.com/fcm/send/abc' }, 'push_subscriptions_endpoint_check'],
    ['an endpoint over 2048 characters', { endpoint: `https://x.id/${'a'.repeat(2040)}` }, 'push_subscriptions_endpoint_check'],
    ['a short public key', { p256dh: 'B'.repeat(86) }, 'push_subscriptions_p256dh_check'],
    ['a public key that is not base64url', { p256dh: `${'B'.repeat(86)}+` }, 'push_subscriptions_p256dh_check'],
    ['a short auth secret', { auth: 'a'.repeat(21) }, 'push_subscriptions_auth_check'],
    ['a user agent over 512 characters', { user_agent: 'a'.repeat(513) }, 'push_subscriptions_user_agent_check'],
  ])('refuses %s', async (_case, values, constraint) => {
    await expect(insertSubscription(ownerA, values)).rejects.toMatchObject({ code: '23514', constraint });
  });

  it('keeps one subscription per endpoint and owner', async () => {
    await insertSubscription(ownerA);
    await expect(insertSubscription(ownerA)).rejects.toMatchObject({ constraint: 'push_subscriptions_endpoint_uk' });
    await expect(insertSubscription(ownerB)).resolves.toBeDefined();
  });
});

describe('settings and worker status', () => {
  it('keeps the account row valid and refuses an unknown channel or an impossible address', async () => {
    const row = await asMigrator('select channels_enabled, email_to from public.user_settings where owner_id = $1', [ownerA]);
    expect(row.rows).toEqual([{ channels_enabled: ['webpush'], email_to: null }]);

    const set = (column: string, value: unknown) =>
      asMigrator(`update public.user_settings set ${column} = $1 where owner_id = $2`, [value, ownerA]);
    await expect(set('channels_enabled', ['sms'])).rejects.toMatchObject({ constraint: 'user_settings_channels_check' });
    await expect(set('email_to', 'a@')).rejects.toMatchObject({ constraint: 'user_settings_email_check' });
    await expect(set('email_to', `${'a'.repeat(316)}@x.id`)).rejects.toMatchObject({ constraint: 'user_settings_email_check' });
    await expect(set('channels_enabled', ['webpush', 'email'])).resolves.toMatchObject({ rowCount: 1 });
    await expect(set('email_to', 'a@x.id')).resolves.toMatchObject({ rowCount: 1 });
  });

  it('worker_status starts with no notify channels and takes only known ones', async () => {
    await asApp(null, (q) =>
      q(`insert into public.worker_status (id, started_at, seen_at, embedding_status) values ('worker', now(), now(), 'off')`),
    );
    expect((await asMigrator('select notify_channels from public.worker_status')).rows).toEqual([{ notify_channels: [] }]);
    const set = (channels: string[]) => asApp(null, (q) => q('update public.worker_status set notify_channels = $1', [channels]));
    await expect(set(['webpush', 'email'])).resolves.toMatchObject({ rowCount: 1 });
    await expect(set(['sms'])).rejects.toMatchObject({ constraint: 'worker_status_notify_channels_check' });
  });
});

describe('ownership', () => {
  it('owner B reads none of owner A rows in the three tables', async () => {
    await insertSubscription(ownerA);
    await insertIntent(ownerA);
    await insertDelivery(ownerA);
    for (const table of TABLES) {
      const count = async (owner: string | null) =>
        (await asApp(owner, (q) => q(`select owner_id from public.${table}`))).rowCount;
      expect([await count(ownerA), await count(ownerB), await count(null)]).toEqual([1, 0, 0]);
    }
  });
});
