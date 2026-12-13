import { createDatabase, createOwnerUnitOfWork } from '@archlin/db/runtime';
import { buildRegistry } from '@archlin/kernel';
import type { Ids, Logger, ModuleRegistry, OwnerScope, OwnerUnitOfWork } from '@archlin/kernel';
import type { Kysely } from 'kysely';
import { issueOwnerScope } from '@archlin/kernel/trusted';
import { zonedInstant } from '@archlin/platform/contracts';
import type { NotificationSettingsInput, SetReminderInput } from '@archlin/platform/contracts';
import {
  createEventPublisher,
  createNotificationSettingsService,
  createPushSubscriptionService,
  createReviewScheduleService,
  createSpaceService,
  createTreeService,
  dispatchOnce,
  PLATFORM_EVENTS,
} from '@archlin/platform/server';
import type { DispatchOutcome, ReviewScheduleService } from '@archlin/platform/server';
import pg from 'pg';
import { createECDH, randomBytes } from 'node:crypto';
import { createTwoOwnerDatabase } from '../db';
import { createInMemoryDeliveryChannel, FakeClock, noopLogger, SequenceIds } from '../fakes';
import type { InMemoryDeliveryChannel } from '../fakes';
import { fixtureMigrations, fixtureModule } from '../../fixtures/fixture-module';

export const HARNESS_ZONE = 'Asia/Jakarta';

// The instant of a wall time in the owner's starting zone.
export const wib = (day: string, time: string): Date => zonedInstant(day, time, HARNESS_ZONE);

export interface NotificationHarness {
  readonly clock: FakeClock;
  readonly db: Kysely<unknown>;
  readonly registry: ModuleRegistry;
  readonly uow: OwnerUnitOfWork;
  // What the digest and reminder runs take.
  readonly deps: { uow: OwnerUnitOfWork; clock: FakeClock; ids: Ids; logger: Logger };
  readonly briefingDeps: { uow: OwnerUnitOfWork; clock: FakeClock; ids: Ids; logger: Logger };
  readonly schedules: ReviewScheduleService;
  readonly webpush: InMemoryDeliveryChannel;
  readonly email: InMemoryDeliveryChannel;
  scope(): OwnerScope;
  dispatch(): Promise<DispatchOutcome>;
  subscribe(path: string): Promise<string>;
  configure(settings: Partial<NotificationSettingsInput>): Promise<void>;
  page(title: string): Promise<string>;
  // A page due today in the digest.
  pin(title: string): Promise<string>;
  remind(title: string, date: string, time: string): Promise<string>;
  // A starred page not opened for months: only Mungkin kamu lupa offers it.
  forgotten(title: string): Promise<string>;
  asMigrator<T extends pg.QueryResultRow = pg.QueryResultRow>(text: string, params?: unknown[]): Promise<T[]>;
  reset(): Promise<void>;
  close(): Promise<void>;
}

// One scratch database per test file, with the fixture module and two accounts; owner A is the one that acts.
export async function createNotificationHarness(): Promise<NotificationHarness> {
  const { urls, ownerA } = await createTwoOwnerDatabase({ extraSets: [fixtureMigrations] });
  const db = createDatabase({ connectionString: urls.app, applicationName: 'notification-test', max: 10 });
  const uow = createOwnerUnitOfWork(db);
  const clock = new FakeClock(wib('2026-12-11', '06:00'));
  const ids = new SequenceIds();
  const logger = noopLogger;
  const registry = buildRegistry([fixtureModule], PLATFORM_EVENTS);
  const publisher = createEventPublisher({ registry, ids, clock });
  const spaces = createSpaceService({ registry, ids, clock });
  const tree = createTreeService({ registry, publisher, clock, ids });
  const schedules = createReviewScheduleService({ clock, ids });
  const devices = createPushSubscriptionService({ clock, ids });
  const settings = createNotificationSettingsService({ clock });
  const scope = () => issueOwnerScope(ownerA);
  let webpush = createInMemoryDeliveryChannel('webpush');
  let email = createInMemoryDeliveryChannel('email');
  let spaceId = '';

  async function asMigrator<T extends pg.QueryResultRow = pg.QueryResultRow>(text: string, params: unknown[] = []): Promise<T[]> {
    const client = new pg.Client({ connectionString: urls.migrator });
    await client.connect();
    try {
      return (await client.query<T>(text, params)).rows;
    } finally {
      await client.end();
    }
  }

  const page = async (title: string): Promise<string> =>
    (
      await uow.write(scope(), (tx) =>
        tree.create(tx, { kind: 'fixture.item', spaceId, parentId: null, title, icon: null, placement: 'last' }),
      )
    ).id;

  const scheduled = async (title: string, input: (entityId: string) => SetReminderInput): Promise<string> => {
    const entityId = await page(title);
    await uow.write(scope(), (tx) => schedules.setReminder(tx, input(entityId)));
    return entityId;
  };

  return {
    clock,
    db,
    registry,
    uow,
    deps: { uow, clock, ids, logger },
    briefingDeps: { uow, clock, ids, logger },
    schedules,
    get webpush() {
      return webpush;
    },
    get email() {
      return email;
    },
    scope,
    dispatch: () =>
      dispatchOnce(
        {
          uow,
          clock,
          logger,
          channels: new Map([
            ['webpush', webpush],
            ['email', email],
          ]),
        },
        scope(),
      ),
    async subscribe(path) {
      const ecdh = createECDH('prime256v1');
      ecdh.generateKeys();
      const input = {
        endpoint: `https://fcm.googleapis.com/fcm/send/${path}`,
        p256dh: ecdh.getPublicKey().toString('base64url'),
        auth: randomBytes(16).toString('base64url'),
      };
      return (await uow.write(scope(), (tx) => devices.subscribe(tx, input, 'Chrome'))).id;
    },
    async configure(overrides) {
      await uow.write(scope(), async (tx) => {
        const { digestTime, quietStart, quietEnd, skipWeekends, channels, emailTo } = await settings.get(tx);
        await settings.update(tx, { digestTime, quietStart, quietEnd, skipWeekends, channels, emailTo, ...overrides });
      });
    },
    page,
    pin: (title) => scheduled(title, (entityId) => ({ entityId, choice: 'daily' })),
    remind: (title, date, time) => scheduled(title, (entityId) => ({ entityId, choice: 'once', date, time })),
    async forgotten(title) {
      const entityId = await page(title);
      await asMigrator('update public.entities set last_viewed_at = $2, created_at = $2, is_starred = true where id = $1', [
        entityId,
        new Date(clock.now().getTime() - 90 * 86_400_000),
      ]);
      return entityId;
    },
    asMigrator,
    async reset() {
      clock.set(wib('2026-12-11', '06:00'));
      webpush = createInMemoryDeliveryChannel('webpush');
      email = createInMemoryDeliveryChannel('email');
      for (const table of ['notification_intents', 'push_subscriptions', 'briefing_actions', 'entities', 'spaces']) {
        await asMigrator(`delete from public.${table}`);
      }
      await asMigrator(
        `update public.user_settings set timezone = $1, digest_time = '07:30', quiet_start = '22:00', quiet_end = '07:00',
           skip_weekends = false, channels_enabled = '{webpush}', email_to = null`,
        [HARNESS_ZONE],
      );
      await asMigrator(
        `insert into public.worker_status (id, started_at, seen_at, embedding_status, notify_channels)
         values ('worker', now(), now(), 'off', '{webpush,email}') on conflict (id) do nothing`,
      );
      spaceId = (await uow.write(scope(), (tx) => spaces.create(tx, { name: 'Basis', icon: null }))).id;
    },
    close: () => db.destroy(),
  };
}
