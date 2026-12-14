import { createDatabase, createOwnerUnitOfWork } from '@archlin/db/runtime';
import { sqlFor } from '@archlin/db/scoped';
import { issueOwnerScope } from '@archlin/kernel/trusted';
import { createTwoOwnerDatabase } from '@archlin/testing/db';
import type { TestDbUrls } from '@archlin/testing/db';
import { FakeClock, SequenceIds } from '@archlin/testing/fakes';
import { sql } from 'kysely';
import pg from 'pg';
import { createECDH, createHash, randomBytes } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { NotificationSettingsInput, PushSubscribeInput } from '../../contracts';
import { createIntent, deliveryStatus } from './intents';
import type { NewIntent } from './intents';
import { createNotificationSettingsService } from './settings-service';
import { createPushSubscriptionService } from './subscriptions';

const NOW = new Date('2026-12-11T01:00:00.000Z');
const LATER = new Date('2026-12-11T03:00:00.000Z');
const clock = new FakeClock(NOW);
const ids = new SequenceIds();
const devices = createPushSubscriptionService({ clock, ids });
const settings = createNotificationSettingsService({ clock });

let urls: TestDbUrls;
let ownerA: string;
let ownerB: string;
let db: ReturnType<typeof createDatabase>;
let uow: ReturnType<typeof createOwnerUnitOfWork>;

const scopeA = () => issueOwnerScope(ownerA);
const scopeB = () => issueOwnerScope(ownerB);

const asMigrator = async (text: string, params: unknown[] = []): Promise<pg.QueryResult> => {
  const client = new pg.Client({ connectionString: urls.migrator });
  await client.connect();
  try {
    return await client.query(text, params);
  } finally {
    await client.end();
  }
};

const subscription = (path: string): PushSubscribeInput => {
  const ecdh = createECDH('prime256v1');
  ecdh.generateKeys();
  return {
    endpoint: `https://fcm.googleapis.com/fcm/send/${path}`,
    p256dh: ecdh.getPublicKey().toString('base64url'),
    auth: randomBytes(16).toString('base64url'),
  };
};

const subscribe = (path: string, userAgent: string | null = 'Chrome') =>
  uow.write(scopeA(), (tx) => devices.subscribe(tx, subscription(path), userAgent));

const DEFAULTS = {
  timezone: 'Asia/Jakarta',
  digestTime: '07:30',
  quietStart: '22:00',
  quietEnd: '07:00',
  skipWeekends: false,
  channels: ['webpush'],
  emailTo: null,
} as const;

const BOTH: NotificationSettingsInput = {
  digestTime: '06:15',
  quietStart: '23:00',
  quietEnd: '05:45',
  skipWeekends: true,
  channels: ['webpush', 'email'],
  emailTo: 'pemilik@example.com',
};

const workerSends = (channels: string[]) =>
  asMigrator(
    `insert into public.worker_status (id, started_at, seen_at, embedding_status, notify_channels)
     values ('worker', $1, $1, 'off', $2)
     on conflict (id) do update set seen_at = excluded.seen_at, notify_channels = excluded.notify_channels`,
    [NOW, channels],
  );

const intent = (overrides: Partial<NewIntent> = {}): NewIntent => ({
  itemKey: 'digest:2026-12-11',
  kind: 'digest',
  title: 'Hari ini',
  body: '2 review',
  url: '/',
  ttlSeconds: 43_200,
  deliverAfter: LATER,
  channels: ['webpush', 'email'],
  ...overrides,
});

const queue = (value: NewIntent) => uow.write(scopeA(), (tx) => createIntent(tx, value, { ids, clock }));

const deliveries = async () =>
  (
    await asMigrator(
      `select channel, target_id, status, attempts, next_attempt_at, lease_until from public.delivery_log
       where owner_id = $1 order by channel, target_id`,
      [ownerA],
    )
  ).rows;

beforeAll(async () => {
  ({ urls, ownerA, ownerB } = await createTwoOwnerDatabase());
  db = createDatabase({ connectionString: urls.app, applicationName: 'notification-services-test', max: 4 });
  uow = createOwnerUnitOfWork(db);
});
afterAll(async () => {
  await db.destroy();
});
beforeEach(async () => {
  clock.set(NOW);
  await asMigrator('delete from public.notification_intents');
  await asMigrator('delete from public.push_subscriptions');
  await asMigrator('delete from public.worker_status');
  await asMigrator(
    `update public.user_settings set digest_time = '07:30', quiet_start = '22:00', quiet_end = '07:00',
       skip_weekends = false, channels_enabled = '{webpush}', email_to = null`,
  );
});

describe('push devices', () => {
  it('stores a device once per endpoint and refreshes its keys on a second subscribe', async () => {
    const first = subscription('a');
    const added = await uow.write(scopeA(), (tx) => devices.subscribe(tx, first, 'x'.repeat(600)));
    clock.advance(1_000);
    const renewed = { ...subscription('a'), endpoint: first.endpoint };
    const again = await uow.write(scopeA(), (tx) => devices.subscribe(tx, renewed, 'Firefox'));

    // The browser finds its own row by this hash, so no endpoint goes back over the wire.
    expect(added).toEqual({
      id: added.id,
      userAgent: 'x'.repeat(512),
      createdAt: NOW.toISOString(),
      lastSuccessAt: null,
      endpointHash: createHash('sha256').update(first.endpoint).digest('hex'),
    });
    expect(again).toEqual({ ...added, userAgent: 'Firefox' });
    expect(await uow.read(scopeA(), (tx) => devices.list(tx))).toEqual([again]);
    const stored = await asMigrator('select p256dh, auth from public.push_subscriptions');
    expect(stored.rows).toEqual([{ p256dh: renewed.p256dh, auth: renewed.auth }]);
  });

  it('unsubscribe removes by endpoint, remove by id, and owner B touches nothing of owner A', async () => {
    const first = await subscribe('a');
    clock.advance(1_000);
    const second = await subscribe('b');
    const endpoint = 'https://fcm.googleapis.com/fcm/send/a';

    await uow.write(scopeB(), (tx) => devices.unsubscribe(tx, { endpoint }));
    await expect(uow.write(scopeB(), (tx) => devices.remove(tx, { deviceId: second.id }))).rejects.toMatchObject({
      code: 'push_device_not_found',
    });
    expect(await uow.read(scopeB(), (tx) => devices.list(tx))).toEqual([]);
    expect(await uow.read(scopeA(), (tx) => devices.list(tx))).toEqual([first, second]);

    await uow.write(scopeA(), (tx) => devices.unsubscribe(tx, { endpoint }));
    await uow.write(scopeA(), (tx) => devices.unsubscribe(tx, { endpoint }));
    await uow.write(scopeA(), (tx) => devices.remove(tx, { deviceId: second.id }));
    expect(await uow.read(scopeA(), (tx) => devices.list(tx))).toEqual([]);
  });
});

describe('notification settings', () => {
  it('reads the defaults of a new account and saves every setting', async () => {
    expect(await uow.read(scopeA(), (tx) => settings.get(tx))).toEqual(DEFAULTS);
    const saved = await uow.write(scopeA(), (tx) => settings.update(tx, BOTH));
    expect(saved).toEqual({ ...BOTH, timezone: 'Asia/Jakarta' });
    expect(await uow.read(scopeA(), (tx) => settings.get(tx))).toEqual(saved);
    expect(await uow.read(scopeB(), (tx) => settings.get(tx))).toEqual(DEFAULTS);
  });

  it('serverChannels reports what the worker said it can send', async () => {
    const read = () => uow.read(scopeA(), (tx) => settings.serverChannels(tx));
    expect(await read()).toEqual({ webpush: false, email: false, workerSeenAt: null, workerStale: false });
    await workerSends(['email']);
    expect(await read()).toEqual({ webpush: false, email: true, workerSeenAt: NOW.toISOString(), workerStale: false });
    // Judged by the server clock that wrote the heartbeat, not the reader's.
    clock.advance(90_001);
    expect(await read()).toMatchObject({ workerStale: true });
  });
});

describe('createIntent', () => {
  it('adds one pending row per device and one for email when owner, worker and intent all allow it', async () => {
    const first = await subscribe('a');
    const second = await subscribe('b');
    await uow.write(scopeA(), (tx) => settings.update(tx, BOTH));
    await workerSends(['webpush', 'email']);

    expect(await queue(intent())).toEqual({ created: true, targets: 3 });

    const row = { status: 'pending', attempts: 0, next_attempt_at: LATER, lease_until: null };
    expect(await deliveries()).toEqual([
      { channel: 'email', target_id: 'email', ...row },
      { channel: 'webpush', target_id: first.id, ...row },
      { channel: 'webpush', target_id: second.id, ...row },
    ]);
    const stored = await asMigrator('select kind, title, body, url, ttl_seconds, deliver_after, created_at from public.notification_intents');
    expect(stored.rows).toEqual([
      { kind: 'digest', title: 'Hari ini', body: '2 review', url: '/', ttl_seconds: 43_200, deliver_after: LATER, created_at: NOW },
    ]);
  });

  it('adds no row for a channel the owner turned off or the worker cannot send', async () => {
    await subscribe('a');
    // No worker has ever reported in.
    expect(await queue(intent({ itemKey: 'digest:2026-12-01' }))).toEqual({ created: true, targets: 0 });
    await workerSends(['email']);
    // The owner has not turned email on.
    expect(await queue(intent({ itemKey: 'digest:2026-12-02' }))).toEqual({ created: true, targets: 0 });
    await uow.write(scopeA(), (tx) => settings.update(tx, BOTH));
    expect(await queue(intent({ itemKey: 'digest:2026-12-03', channels: ['webpush'] }))).toEqual({ created: true, targets: 0 });
    await workerSends(['webpush', 'email']);
    expect(await queue(intent({ itemKey: 'digest:2026-12-04', channels: ['email'] }))).toEqual({ created: true, targets: 1 });
    expect((await deliveries()).map((row) => row.channel)).toEqual(['email']);
  });

  it('a second intent with the same key changes nothing', async () => {
    await subscribe('a');
    await workerSends(['webpush']);
    await queue(intent());
    const before = await deliveries();
    await subscribe('b');
    expect(await queue(intent({ body: '9 review', deliverAfter: NOW }))).toEqual({ created: false, targets: 0 });
    expect(await deliveries()).toEqual(before);
    expect((await asMigrator('select body from public.notification_intents')).rows).toEqual([{ body: '2 review' }]);
  });

  it('an intent for an owner without devices is kept with zero targets', async () => {
    await workerSends(['webpush']);
    expect(await queue(intent())).toEqual({ created: true, targets: 0 });
    expect((await asMigrator('select item_key from public.notification_intents')).rows).toEqual([{ item_key: 'digest:2026-12-11' }]);
  });

  it('deliveryStatus lists one row per target of the item', async () => {
    const device = await subscribe('a');
    await uow.write(scopeA(), (tx) => settings.update(tx, BOTH));
    await workerSends(['webpush', 'email']);
    await queue(intent());
    await queue(intent({ itemKey: 'test:00000000-0000-7000-8000-000000000001', kind: 'test' }));

    expect(await uow.read(scopeA(), (tx) => deliveryStatus(tx, 'digest:2026-12-11'))).toEqual([
      { channel: 'email', targetId: 'email', status: 'pending', error: null },
      { channel: 'webpush', targetId: device.id, status: 'pending', error: null },
    ]);
    expect(await uow.read(scopeB(), (tx) => deliveryStatus(tx, 'digest:2026-12-11'))).toEqual([]);
    expect(await uow.read(scopeA(), (tx) => sql`select 1 from public.delivery_log`.execute(sqlFor(tx)).then((r) => r.rows.length))).toBe(4);
  });
});
