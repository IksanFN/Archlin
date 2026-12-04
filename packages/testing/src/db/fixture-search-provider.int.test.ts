import { createDatabase, createOwnerUnitOfWork } from '@archlin/db/runtime';
import { buildRegistry, systemIds } from '@archlin/kernel';
import { issueOwnerScope } from '@archlin/kernel/trusted';
import { createEventPublisher, createSpaceService, createTreeService, PLATFORM_EVENTS } from '@archlin/platform/server';
import { afterAll } from 'vitest';
import { fixtureMigrations, fixtureModule } from '../../fixtures/fixture-module';
import { searchProviderContract } from '../contracts';
import { FakeClock } from '../fakes';
import { createTwoOwnerDatabase } from './multi-owner';

const registry = buildRegistry([fixtureModule], PLATFORM_EVENTS);
const clock = new FakeClock(new Date('2026-11-17T00:00:00.000Z'));
const publisher = createEventPublisher({ registry, ids: systemIds, clock });
const spaces = createSpaceService({ registry, ids: systemIds, clock });
const tree = createTreeService({ registry, publisher, clock, ids: systemIds });

let db: ReturnType<typeof createDatabase> | undefined;

afterAll(async () => {
  await db?.destroy();
});

async function setupFixtureProvider() {
  const provider = registry.searchProviderFor('fixture.item');
  if (provider === undefined) throw new Error('fixture.item has no search provider');

  const { urls, ownerA } = await createTwoOwnerDatabase({ extraSets: [fixtureMigrations] });
  db = createDatabase({ connectionString: urls.app, applicationName: 'fixture-search-provider-test', max: 2 });
  const uow = createOwnerUnitOfWork(db);
  const scope = issueOwnerScope(ownerA);
  const space = await uow.write(scope, (tx) => spaces.create(tx, { name: 'Uji', icon: null }));

  return {
    uow,
    scope,
    provider,
    createEntity: async (title: string) => {
      const node = await uow.write(scope, (tx) =>
        tree.create(tx, { kind: 'fixture.item', spaceId: space.id, parentId: null, title, icon: null, placement: 'last' }),
      );
      return node.id;
    },
    trashEntity: async (id: string) => {
      await uow.write(scope, (tx) => tree.trash(tx, id));
    },
  };
}

searchProviderContract('fixture.item', setupFixtureProvider);
