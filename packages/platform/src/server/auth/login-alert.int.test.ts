import { createAuthHarness, TEST_META, VALID_SETUP } from '@archlin/testing/auth';
import type { AuthHarness } from '@archlin/testing/auth';
import { SequenceIds } from '@archlin/testing/fakes';
import { createECDH, randomBytes } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createPushSubscriptionService } from '../notifications/subscriptions';

const PHONE = 'Mozilla/5.0 (Linux; Android 15) AppleWebKit/537.36 Chrome/141.0 Mobile Safari/537.36';

let h: AuthHarness;

const alerts = async () =>
  (
    await h.asMigrator(
      `select item_key, title, body, url, ttl_seconds, deliver_after from public.notification_intents
       where kind = 'login' order by created_at, item_key`,
    )
  ).rows;

const login = async (userAgent: string | null) => {
  const result = await h.auth.login(
    { email: VALID_SETUP.email, password: VALID_SETUP.password },
    { ...TEST_META, userAgent },
  );
  if (result.status !== 'authenticated') throw new Error('expected a session');
  return (await h.auth.authenticate(result.session.token)).sessionPublicId;
};

beforeAll(async () => {
  h = await createAuthHarness();
});
afterAll(async () => {
  await h.close();
});
beforeEach(async () => {
  await h.reset();
  await h.asMigrator(
    `insert into public.worker_status (id, started_at, seen_at, embedding_status, notify_channels)
     values ('worker', now(), now(), 'off', '{webpush,email}') on conflict (id) do nothing`,
  );
});

describe('login alert', () => {
  it('a login from a new browser queues one web push alert to the security page and a known browser queues none', async () => {
    const setup = await h.auth.setup(VALID_SETUP, TEST_META);
    const ctx = await h.auth.authenticate(setup.token);
    const ecdh = createECDH('prime256v1');
    ecdh.generateKeys();
    const devices = createPushSubscriptionService({ clock: h.clock, ids: new SequenceIds() });
    await h.uow.write(ctx.scope, (tx) =>
      devices.subscribe(
        tx,
        {
          endpoint: 'https://fcm.googleapis.com/fcm/send/a',
          p256dh: ecdh.getPublicKey().toString('base64url'),
          auth: randomBytes(16).toString('base64url'),
        },
        'Chrome',
      ),
    );
    const before = await alerts();

    await login(TEST_META.userAgent);
    expect(await alerts()).toEqual(before);

    const session = await login(PHONE);
    await login(PHONE);

    // The test clock reads 01:00 UTC, which is 08.00 where the owner is.
    expect((await alerts()).slice(before.length)).toEqual([
      {
        item_key: `login:${session}`,
        title: 'Login baru',
        body: 'Chrome di Android · 08.00',
        url: '/settings/security',
        ttl_seconds: 3_600,
        deliver_after: h.clock.now(),
      },
    ]);
    expect((await h.asMigrator('select item_key, channel, status from public.delivery_log')).rows).toEqual([
      { item_key: `login:${session}`, channel: 'webpush', status: 'pending' },
    ]);
  });

  it('treats a login without a user agent like any other browser', async () => {
    await h.auth.setup(VALID_SETUP, TEST_META);
    const before = (await alerts()).length;
    await login(null);
    await login(null);
    expect((await alerts()).slice(before).map((row) => row.body)).toEqual(['Perangkat tidak dikenal · 08.00']);
  });
});
