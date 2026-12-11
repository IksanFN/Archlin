import { createDatabase, createOwnerUnitOfWork } from '@archlin/db/runtime';
import { sqlFor } from '@archlin/db/scoped';
import { buildRegistry, systemIds } from '@archlin/kernel';
import type { ContextSource, ContextSubject, WriteTx } from '@archlin/kernel';
import { issueOwnerScope } from '@archlin/kernel/trusted';
import { contextSourceContract } from '@archlin/testing/contracts';
import type { ContextSourceHarness } from '@archlin/testing/contracts';
import { createTwoOwnerDatabase } from '@archlin/testing/db';
import { FakeClock } from '@archlin/testing/fakes';
import { fixtureMigrations, fixtureModule, fixtureSameSpaceSource } from '@archlin/testing/fixture-module';
import { sql } from 'kysely';
import { afterAll, beforeAll } from 'vitest';
import { createSpaceService, createTreeService } from '../entities';
import { createEventPublisher } from '../events';
import { createLinkService } from '../links';
import { PLATFORM_EVENTS } from '../platform-events';
import { createSearchIndexer } from '../search';
import { createBacklinkSource } from './sources/backlink';
import { createExplicitTriggerSource } from './sources/explicit-trigger';
import { createSimilarSource } from './sources/similar';
import { createTriggerService } from './trigger-service';

const clock = new FakeClock(new Date('2026-12-11T01:00:00.000Z'));
const registry = buildRegistry([fixtureModule], PLATFORM_EVENTS);
const publisher = createEventPublisher({ registry, ids: systemIds, clock });
const spaces = createSpaceService({ registry, ids: systemIds, clock });
const tree = createTreeService({ registry, publisher, clock, ids: systemIds });
const links = createLinkService({ registry, ids: systemIds, clock });
const indexer = createSearchIndexer({ registry, clock });
const triggers = createTriggerService({ clock, ids: systemIds });

let ownerA: string;
let db: ReturnType<typeof createDatabase>;
let uow: ReturnType<typeof createOwnerUnitOfWork>;
let spaceId: string;

const write = <T>(work: (tx: WriteTx) => Promise<T>) => uow.write(issueOwnerScope(ownerA), work);

const page = (title: string) =>
  write(async (tx) => {
    const node = await tree.create(tx, {
      kind: 'fixture.item',
      spaceId,
      parentId: null,
      title,
      icon: null,
      placement: 'last',
    });
    await indexer.index(tx, node.id);
    return node.id;
  });

const subjectOf = (id: string, text = ''): ContextSubject => ({
  entity: { id, kind: 'fixture.item' },
  title: 'Dibuka',
  text,
  tagIds: [],
  spaceId,
});

const harnessFor = async (
  source: ContextSource,
  seedRelated: ContextSourceHarness['seedRelated'],
): Promise<ContextSourceHarness> => ({
  uow,
  scope: issueOwnerScope(ownerA),
  source,
  seedRelated,
  trash: (entityId) => write((tx) => tree.trash(tx, entityId)).then(() => undefined),
});

beforeAll(async () => {
  const created = await createTwoOwnerDatabase({ extraSets: [fixtureMigrations] });
  ownerA = created.ownerA;
  db = createDatabase({ connectionString: created.urls.app, applicationName: 'context-contract-test', max: 4 });
  uow = createOwnerUnitOfWork(db);
  spaceId = (await write((tx) => spaces.create(tx, { name: 'Utama', icon: null }))).id;
});

afterAll(async () => {
  await db.destroy();
});

contextSourceContract('platform.explicitTrigger', () =>
  harnessFor(createExplicitTriggerSource(), async () => {
    const open = await page('Dibuka');
    const rule = await page('Aturan');
    for (const entityId of [open, rule]) {
      await write((tx) =>
        triggers.add(tx, { entityId, type: 'keyword', value: 'kontrak', severity: 'info', message: null }),
      );
    }
    return { subject: subjectOf(open, 'kontrak baru'), relatedId: rule };
  }),
);

contextSourceContract('platform.backlink', () =>
  harnessFor(createBacklinkSource(), async () => {
    const open = await page('Dibuka');
    const linking = await page('Menautkan');
    for (const sourceId of [open, linking]) {
      await write((tx) =>
        links.sync(tx, {
          sourceId,
          spaceId,
          refs: [{ targetId: open, targetTitle: 'Dibuka', kind: 'wikilink', snippet: '' }],
        }),
      );
    }
    return { subject: subjectOf(open), relatedId: linking };
  }),
);

contextSourceContract('platform.similar', () =>
  harnessFor(
    createSimilarSource({
      provider: { modelKey: 'fake@1/fp32' },
      settings: { similarThreshold: 0.8 },
      kinds: registry,
    }),
    async () => {
      const open = await page('Dibuka');
      const twin = await page('Kembar');
      // Each seed gets its own direction, so pages of earlier cases are not similar to this one.
      const vector = `[${Array.from({ length: 384 }, () => Math.random() - 0.5).join(',')}]`;
      await write(async (tx) => {
        for (const entityId of [open, twin]) {
          await sql`insert into public.search_chunks
                      (owner_id, entity_id, model_key, chunk_index, heading_path, text, input_hash, embedding, created_at)
                    values (${ownerA}, ${entityId}, 'fake@1/fp32/c1', 0, '', 'isi', repeat('a', 64), ${vector}::vector,
                            ${clock.now()})`.execute(sqlFor(tx));
        }
      });
      return { subject: subjectOf(open), relatedId: twin };
    },
  ),
);

contextSourceContract('fixture.sameSpace', () =>
  harnessFor(fixtureSameSpaceSource, async () => {
    const open = await page('Dibuka');
    const neighbour = await page('Tetangga');
    return { subject: subjectOf(open), relatedId: neighbour };
  }),
);
