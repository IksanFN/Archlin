import { createDatabase, createOwnerUnitOfWork } from '@archlin/db/runtime';
import { buildCaptureTargets, buildRegistry, systemIds } from '@archlin/kernel';
import { issueOwnerScope } from '@archlin/kernel/trusted';
import {
  createBlobService,
  createCaptureService,
  createEventPublisher,
  createSpaceService,
  createTreeService,
  PLATFORM_EVENTS,
} from '@archlin/platform/server';
import pg from 'pg';
import { afterAll } from 'vitest';
import { createFixtureCaptureTargets, fixtureMigrations, fixtureModule } from '../../fixtures/fixture-module';
import { captureTargetContract } from '../contracts';
import { createInMemoryStorage, FakeClock, noopLogger, noRelatedSearch } from '../fakes';
import { createTwoOwnerDatabase } from './multi-owner';

const registry = buildRegistry([fixtureModule], PLATFORM_EVENTS);
const clock = new FakeClock(new Date('2026-12-04T00:00:00.000Z'));
const publisher = createEventPublisher({ registry, ids: systemIds, clock });
const spaces = createSpaceService({ registry, ids: systemIds, clock });
const tree = createTreeService({ registry, publisher, clock, ids: systemIds });
const blobs = createBlobService({ registry, files: createInMemoryStorage(clock), clock });

let db: ReturnType<typeof createDatabase> | undefined;

afterAll(async () => {
  await db?.destroy();
});

async function setupFixtureNote() {
  const { urls, ownerA } = await createTwoOwnerDatabase({ extraSets: [fixtureMigrations] });
  db = createDatabase({ connectionString: urls.app, applicationName: 'fixture-capture-target-test', max: 2 });
  const uow = createOwnerUnitOfWork(db);
  const scope = issueOwnerScope(ownerA);
  const space = await uow.write(scope, (tx) => spaces.create(tx, { name: 'Uji', icon: null }));
  const [target] = createFixtureCaptureTargets({ tree });
  if (target === undefined) throw new Error('fixture.note is missing');
  const capture = createCaptureService({
    uow,
    blobs,
    targets: buildCaptureTargets(['fixture'], [target]),
    registry,
    search: noRelatedSearch,
    settings: { duplicateThresholds: { semantic: 0.92, trigram: 0.8 } },
    clock,
    ids: systemIds,
    logger: noopLogger,
  });

  return {
    uow,
    scope,
    target,
    async item() {
      const { inboxItemId } = await capture.capture(scope, {
        sourceAdapter: 'quick',
        clientCaptureId: crypto.randomUUID(),
        text: 'isi kontrak',
        url: null,
        sourceLabel: null,
        files: [],
      });
      return {
        id: inboxItemId,
        sourceLabel: null,
        rawText: 'isi kontrak',
        url: null,
        createdAt: clock.now(),
        timeZone: 'Asia/Jakarta',
        files: [],
      };
    },
    validInput: async () => ({ spaceId: space.id, title: 'Kontrak' }),
    invalidInput: { spaceId: space.id, title: '   ' },
    async writes() {
      const client = new pg.Client({ connectionString: urls.migrator });
      await client.connect();
      try {
        return Number((await client.query('SELECT count(*) AS n FROM public.fixture_item_texts')).rows[0].n);
      } finally {
        await client.end();
      }
    },
  };
}

captureTargetContract('fixture.note', setupFixtureNote);
