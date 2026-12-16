import { createDatabase, createOwnerUnitOfWork } from '@archlin/db/runtime';
import { issueOwnerScope } from '@archlin/kernel/trusted';
import { createTwoOwnerDatabase } from '@archlin/testing/db';
import type { TestDbUrls } from '@archlin/testing/db';
import { createInMemoryDeliveryChannel, FakeClock, noopLogger, SequenceIds } from '@archlin/testing/fakes';
import type { InMemoryDeliveryChannel } from '@archlin/testing/fakes';
import { createMemoryDestination } from '@archlin/testing/logging';
import pg from 'pg';
import { createECDH, randomBytes } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { NotificationSettingsInput } from '../../contracts';
import { createLogger } from '../logging';
import type { DeliveryChannel } from './channel';
import { claimDeliveries, createDispatchTask, dispatchOnce, recordResult } from './dispatcher';
import type { DispatchDeps, DispatchOutcome } from './dispatcher';
import { createIntent } from './intents';
import type { NewIntent } from './intents';
import { createNotificationSettingsService } from './settings-service';
import { createPushSubscriptionService } from './subscriptions';

const NOW = new Date('2026-12-11T01:00:00.000Z');
const MINUTE = 60_000;
const SECRET_ENDPOINT = 'SENTINEL-endpoint';
const SECRET_EMAIL = 'sentinel-alamat@example.com';
const SECRET_BODY = 'SENTINEL-body';

const clock = new FakeClock(NOW);
const ids = new SequenceIds();
const devices = createPushSubscriptionService({ clock, ids });
const settings = createNotificationSettingsService({ clock });

let urls: TestDbUrls;
let ownerA: string;
let db: ReturnType<typeof createDatabase>;
let uow: ReturnType<typeof createOwnerUnitOfWork>;
let webpush: InMemoryDeliveryChannel;
let email: InMemoryDeliveryChannel;

const scope = () => issueOwnerScope(ownerA);

const asMigrator = async <T extends pg.QueryResultRow = pg.QueryResultRow>(text: string, params: unknown[] = []): Promise<T[]> => {
  const client = new pg.Client({ connectionString: urls.migrator });
  await client.connect();
  try {
    return (await client.query<T>(text, params)).rows;
  } finally {
    await client.end();
  }
};

const deps = (overrides: Partial<DispatchDeps> = {}): DispatchDeps => ({
  uow,
  clock,
  logger: noopLogger,
  channels: new Map<'webpush' | 'email', DeliveryChannel>([
    ['webpush', webpush],
    ['email', email],
  ]),
  ...overrides,
});

const run = (overrides: Partial<DispatchDeps> = {}): Promise<DispatchOutcome> => dispatchOnce(deps(overrides), scope());

const NOTHING: DispatchOutcome = { sent: 0, failed: 0, gone: 0, unknown: 0, retried: 0 };

const subscribe = (path: string) => {
  const ecdh = createECDH('prime256v1');
  ecdh.generateKeys();
  return uow.write(scope(), (tx) =>
    devices.subscribe(
      tx,
      {
        endpoint: `https://fcm.googleapis.com/fcm/send/${path}`,
        p256dh: ecdh.getPublicKey().toString('base64url'),
        auth: randomBytes(16).toString('base64url'),
      },
      'Chrome',
    ),
  );
};

const configure = (overrides: Partial<NotificationSettingsInput> = {}) =>
  uow.write(scope(), (tx) =>
    settings.update(tx, {
      digestTime: '07:30',
      quietStart: '22:00',
      quietEnd: '07:00',
      skipWeekends: false,
      channels: ['webpush', 'email'],
      emailTo: SECRET_EMAIL,
      ...overrides,
    }),
  );

const queue = (overrides: Partial<NewIntent> = {}) =>
  uow.write(scope(), (tx) =>
    createIntent(
      tx,
      {
        itemKey: 'digest:2026-12-11',
        kind: 'digest',
        title: 'Hari ini',
        body: SECRET_BODY,
        url: '/',
        ttlSeconds: 43_200,
        deliverAfter: NOW,
        channels: ['webpush'],
        ...overrides,
      },
      { ids, clock },
    ),
  );

interface Row {
  channel: string;
  target_id: string;
  status: string;
  attempts: number;
  next_attempt_at: Date | null;
  error: string | null;
  sent_at: Date | null;
}

const rows = () =>
  asMigrator<Row>(
    `select channel, target_id, status, attempts, next_attempt_at, error, sent_at from public.delivery_log
     order by channel, target_id`,
  );

beforeAll(async () => {
  const database = await createTwoOwnerDatabase();
  ({ urls, ownerA } = database);
  db = createDatabase({ connectionString: urls.app, applicationName: 'dispatcher-test', max: 6 });
  uow = createOwnerUnitOfWork(db);
  await asMigrator(
    `insert into public.worker_status (id, started_at, seen_at, embedding_status, notify_channels)
     values ('worker', now(), now(), 'off', '{webpush,email}')`,
  );
});
afterAll(async () => {
  await db.destroy();
});
beforeEach(async () => {
  clock.set(NOW);
  webpush = createInMemoryDeliveryChannel('webpush');
  email = createInMemoryDeliveryChannel('email');
  await asMigrator('delete from public.notification_intents');
  await asMigrator('delete from public.push_subscriptions');
  await configure();
});

describe('dispatchOnce', () => {
  it('sends a pending delivery once and records sent', async () => {
    const device = await subscribe('a');
    await queue();

    expect(await run()).toEqual({ ...NOTHING, sent: 1 });
    expect(await run()).toEqual(NOTHING);

    expect(webpush.sent).toEqual([
      {
        target: expect.objectContaining({ channel: 'webpush', id: device.id }),
        message: {
          title: 'Hari ini',
          body: SECRET_BODY,
          url: '/',
          tag: 'digest:2026-12-11',
          itemKey: 'digest:2026-12-11',
          ttlSeconds: 43_200,
        },
      },
    ]);
    expect(await rows()).toEqual([
      { channel: 'webpush', target_id: device.id, status: 'sent', attempts: 1, next_attempt_at: null, error: null, sent_at: NOW },
    ]);
    expect((await uow.read(scope(), (tx) => devices.list(tx)))[0]?.lastSuccessAt).toBe(NOW.toISOString());
  });

  it('waits for deliver_after', async () => {
    await subscribe('a');
    await queue({ deliverAfter: new Date(NOW.getTime() + 10 * MINUTE) });
    clock.advance(10 * MINUTE - 1);
    expect(await run()).toEqual(NOTHING);
    clock.advance(1);
    expect(await run()).toEqual({ ...NOTHING, sent: 1 });
  });

  it('two dispatchers in parallel send each target once', async () => {
    await subscribe('a');
    await subscribe('b');
    await queue();

    const outcomes = await Promise.all([run(), run()]);

    expect(outcomes.reduce((n, o) => n + o.sent, 0)).toBe(2);
    expect(webpush.sent).toHaveLength(2);
    expect((await rows()).map((row) => [row.status, row.attempts])).toEqual([
      ['sent', 1],
      ['sent', 1],
    ]);
  });

  it('retries a failure after 1, 5 and 15 minutes and then gives up', async () => {
    await subscribe('a');
    await queue();
    webpush.script(...Array.from({ length: 4 }, () => ({ status: 'failed', error: 'server_error' }) as const));

    expect(await run()).toEqual({ ...NOTHING, retried: 1 });
    let attempts = 1;
    for (const wait of [MINUTE, 5 * MINUTE, 15 * MINUTE]) {
      expect((await rows())[0]).toMatchObject({
        status: 'failed',
        attempts,
        error: 'server_error',
        next_attempt_at: new Date(clock.now().getTime() + wait),
      });
      clock.advance(wait - 1);
      expect(await run()).toEqual(NOTHING);
      clock.advance(1);
      attempts += 1;
      expect(await run()).toEqual(attempts < 4 ? { ...NOTHING, retried: 1 } : { ...NOTHING, failed: 1 });
    }
    expect((await rows())[0]).toMatchObject({ status: 'failed', attempts: 4, next_attempt_at: null });
    clock.advance(24 * 60 * MINUTE);
    expect(await run()).toEqual(NOTHING);
    expect(webpush.sent).toHaveLength(4);
  });

  it('a 410 removes that device while another device still gets sent', async () => {
    const first = await subscribe('a');
    const second = await subscribe('b');
    await queue();
    webpush.script({ status: 'gone' });

    expect(await run()).toEqual({ ...NOTHING, sent: 1, gone: 1 });

    const gone = webpush.sent[0]?.target.id;
    const kept = gone === first.id ? second.id : first.id;
    expect((await uow.read(scope(), (tx) => devices.list(tx))).map((device) => device.id)).toEqual([kept]);
    expect((await rows()).map((row) => [row.target_id, row.status]).sort()).toEqual(
      [
        [gone, 'gone'],
        [kept, 'sent'],
      ].sort(),
    );
  });

  it('a web push whose lease expired after the provider accepted it is sent again with the same topic and tag', async () => {
    await subscribe('a');
    await queue();
    const { claimed } = await claimDeliveries(deps(), scope());
    const [delivery] = claimed;
    if (!delivery) throw new Error('nothing was claimed');
    // The worker dies here: the provider has the message, the result was never written.
    await webpush.deliver(delivery.target, delivery.message);

    clock.advance(MINUTE);
    expect(await run()).toEqual(NOTHING);
    clock.advance(1);
    expect(await run()).toEqual({ ...NOTHING, retried: 1, sent: 1 });

    expect(webpush.sent).toHaveLength(2);
    expect(webpush.sent[1]?.message).toEqual(webpush.sent[0]?.message);
    expect((await rows())[0]).toMatchObject({ status: 'sent', attempts: 2 });
  });

  it('a result arriving after the lease was taken over is ignored', async () => {
    await subscribe('a');
    await queue();
    const { claimed } = await claimDeliveries(deps(), scope());
    const [stale] = claimed;
    if (!stale) throw new Error('nothing was claimed');
    clock.advance(MINUTE + 1);
    await run();

    expect(await recordResult(deps(), scope(), stale, { status: 'failed', error: 'server_error' })).toBeNull();
    expect((await rows())[0]).toMatchObject({ status: 'sent', attempts: 2, error: null });
  });

  it('gives up on a web push whose lease expired on its last attempt', async () => {
    await subscribe('a');
    await queue();
    await claimDeliveries(deps(), scope());
    // Three earlier attempts were lost the same way.
    await asMigrator('update public.delivery_log set attempts = 4');
    clock.advance(MINUTE + 1);
    expect(await run()).toEqual({ ...NOTHING, unknown: 1 });
    expect((await rows())[0]).toMatchObject({ status: 'unknown', attempts: 4, error: 'lease_expired', next_attempt_at: null });
  });

  it('an email whose lease expired, timed out or lost its connection is recorded unknown and never sent again', async () => {
    await queue({ channels: ['email'] });
    const { claimed } = await claimDeliveries(deps(), scope());
    const [delivery] = claimed;
    if (!delivery) throw new Error('nothing was claimed');
    await email.deliver(delivery.target, delivery.message);
    clock.advance(MINUTE + 1);
    expect(await run()).toEqual({ ...NOTHING, unknown: 1 });
    expect((await rows())[0]).toMatchObject({ status: 'unknown', error: 'lease_expired' });

    for (const [key, error] of [
      ['digest:2026-12-12', 'timeout'],
      ['digest:2026-12-13', 'connection_lost'],
    ] as const) {
      await queue({ channels: ['email'], itemKey: key, deliverAfter: clock.now() });
      email.script({ status: 'failed', error });
      expect(await run(), error).toEqual({ ...NOTHING, unknown: 1 });
    }
    clock.advance(24 * 60 * MINUTE);
    expect(await run()).toEqual(NOTHING);
    expect(email.sent).toHaveLength(3);
  });

  it('retries a web push that timed out, and an email whose server was never reached', async () => {
    await subscribe('a');
    await queue({ channels: ['webpush', 'email'] });
    webpush.script({ status: 'failed', error: 'timeout' });
    email.script({ status: 'failed', error: 'network' });
    expect(await run()).toEqual({ ...NOTHING, retried: 2 });
  });

  it('a delivery for a channel the owner turned off ends as channel_disabled', async () => {
    await subscribe('a');
    await queue({ channels: ['webpush', 'email'] });
    await configure({ channels: [], emailTo: SECRET_EMAIL });

    expect(await run()).toEqual({ ...NOTHING, failed: 2 });
    expect((await rows()).map((row) => [row.status, row.error, row.next_attempt_at])).toEqual([
      ['failed', 'channel_disabled', null],
      ['failed', 'channel_disabled', null],
    ]);
    expect([...webpush.sent, ...email.sent]).toEqual([]);
  });

  it('drops an email whose address was removed and a push whose device is gone', async () => {
    const device = await subscribe('a');
    await queue({ channels: ['webpush', 'email'] });
    await uow.write(scope(), (tx) => devices.remove(tx, { deviceId: device.id }));
    await configure({ channels: ['webpush'], emailTo: null });
    await asMigrator(`update public.user_settings set channels_enabled = '{webpush,email}'`);

    expect(await run()).toEqual({ ...NOTHING, failed: 1, gone: 1 });
    expect((await rows()).map((row) => [row.channel, row.status, row.error])).toEqual([
      ['email', 'failed', 'channel_disabled'],
      ['webpush', 'gone', null],
    ]);
  });

  it('retries a delivery whose channel this worker has not loaded', async () => {
    await subscribe('a');
    await queue();
    expect(await run({ channels: new Map() })).toEqual({ ...NOTHING, retried: 1 });
    expect((await rows())[0]).toMatchObject({ status: 'failed', error: 'channel_unavailable' });
  });

  it('gives up waiting for an attempt that never answers, before its lease runs out', async () => {
    await subscribe('a');
    await queue();
    const hanging: DeliveryChannel = { id: 'webpush', deliver: () => new Promise(() => {}) };
    expect(await run({ channels: new Map([['webpush', hanging]]), leaseMs: 200 })).toEqual({ ...NOTHING, retried: 1 });
    expect((await rows())[0]).toMatchObject({ status: 'failed', error: 'timeout' });
  });

  it('holds back a digest the worker could not send before quiet hours, but not a login alert', async () => {
    await subscribe('a');
    await queue();
    // The worker comes back at 22:30 where the owner is.
    clock.set(new Date('2026-12-11T15:30:00.000Z'));
    await queue({ itemKey: 'login:x', kind: 'login', deliverAfter: clock.now() });

    expect(await run()).toEqual({ ...NOTHING, sent: 1 });
    expect(webpush.sent.map(({ message }) => message.itemKey)).toEqual(['login:x']);
    const held = (await asMigrator<Row>(`select * from public.delivery_log where item_key = 'digest:2026-12-11'`))[0];
    expect(held).toMatchObject({ status: 'pending', attempts: 0, next_attempt_at: new Date('2026-12-12T00:00:00.000Z') });

    clock.set(new Date('2026-12-12T00:00:00.000Z'));
    expect(await run()).toEqual({ ...NOTHING, sent: 1 });
  });

  it('holds back a retry that would ring during quiet hours', async () => {
    await subscribe('a');
    // 21:59 where the owner is, one minute before quiet hours.
    clock.set(new Date('2026-12-11T14:59:00.000Z'));
    await queue({ deliverAfter: clock.now() });
    webpush.script({ status: 'failed', error: 'server_error' });
    expect(await run()).toEqual({ ...NOTHING, retried: 1 });

    clock.advance(MINUTE);
    expect(await run()).toEqual(NOTHING);
    expect((await rows())[0]).toMatchObject({ status: 'failed', attempts: 1, next_attempt_at: new Date('2026-12-12T00:00:00.000Z') });
    clock.set(new Date('2026-12-12T00:00:00.000Z'));
    expect(await run()).toEqual({ ...NOTHING, sent: 1 });
  });

  it('claims no more than a batch at a time', async () => {
    await subscribe('a');
    await subscribe('b');
    await subscribe('c');
    await queue();
    expect(await run({ batchSize: 2 })).toEqual({ ...NOTHING, sent: 2 });
    expect(await run({ batchSize: 2 })).toEqual({ ...NOTHING, sent: 1 });
  });

  it('dispatch never logs the endpoint, the email address or the payload', async () => {
    const destination = createMemoryDestination();
    const logger = createLogger({ level: 'debug', service: 'test', destination });
    await subscribe(SECRET_ENDPOINT);
    await subscribe(`${SECRET_ENDPOINT}-2`);
    await queue({ channels: ['webpush', 'email'] });
    webpush.script({ status: 'gone' }, { status: 'failed', error: 'server_error' });
    email.script({ status: 'failed', error: 'timeout' });

    await run({ logger });

    const logs = destination.text();
    for (const secret of [SECRET_ENDPOINT, SECRET_EMAIL, SECRET_BODY, 'Hari ini']) expect(logs).not.toContain(secret);
    const lines = destination.lines().map((line) => JSON.parse(line) as Record<string, unknown>);
    expect(lines).toContainEqual(expect.objectContaining({ msg: 'notifications dispatched', gone: 1, retried: 1, unknown: 1 }));
    expect(lines).toContainEqual(expect.objectContaining({ msg: 'notification delivery failed', channel: 'email', error: 'timeout' }));
  });

  it('runs as the worker task every five seconds', async () => {
    await subscribe('a');
    await queue();
    const task = createDispatchTask(deps());
    expect(task).toMatchObject({ id: 'platform.notificationDispatch', intervalMs: 5_000 });
    await task.run(scope(), new AbortController().signal);
    expect(webpush.sent).toHaveLength(1);
  });
});
