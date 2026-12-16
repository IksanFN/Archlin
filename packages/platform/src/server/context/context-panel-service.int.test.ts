import { createDatabase, createOwnerUnitOfWork } from '@archlin/db/runtime';
import { sqlFor } from '@archlin/db/scoped';
import { buildRegistry, defineContextSource, defineModule, systemIds } from '@archlin/kernel';
import type { ContextSubject, ModuleDraft, WriteTx } from '@archlin/kernel';
import { issueOwnerScope } from '@archlin/kernel/trusted';
import { createTwoOwnerDatabase } from '@archlin/testing/db';
import type { TestDbUrls } from '@archlin/testing/db';
import { FakeClock, noopLogger } from '@archlin/testing/fakes';
import { fixtureMigrations, fixtureModule } from '@archlin/testing/fixture-module';
import { createMemoryDestination } from '@archlin/testing/logging';
import { sql } from 'kysely';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { AddTriggerInput, ContextEntry } from '../../contracts';
import { createSpaceService, createTagService, createTreeService } from '../entities';
import { createEventPublisher } from '../events';
import { createLinkService } from '../links';
import { createLogger } from '../logging';
import { PLATFORM_EVENTS } from '../platform-events';
import { createSearchIndexer } from '../search';
import { createContextPanelService } from './context-panel-service';
import { createTriggerService } from './trigger-service';

const SENTINEL = 'SENTINEL-context-text';
const clock = new FakeClock(new Date('2026-12-11T01:00:00.000Z'));
const registry = buildRegistry([fixtureModule], PLATFORM_EVENTS);
const publisher = createEventPublisher({ registry, ids: systemIds, clock });
const spaces = createSpaceService({ registry, ids: systemIds, clock });
const tree = createTreeService({ registry, publisher, clock, ids: systemIds });
const tags = createTagService({ tree, ids: systemIds, clock });
const links = createLinkService({ registry, ids: systemIds, clock });
const indexer = createSearchIndexer({ registry, clock });
const triggers = createTriggerService({ clock, ids: systemIds });

// The fixture's own source lists every other item of a space, which would drown the reasons under test.
const quietFixture: ModuleDraft = { ...fixtureModule, contextSources: [] };

let urls: TestDbUrls;
let ownerA: string;
let db: ReturnType<typeof createDatabase>;
let uow: ReturnType<typeof createOwnerUnitOfWork>;
let spaceId: string;

const scope = () => issueOwnerScope(ownerA);
const write = <T>(work: (tx: WriteTx) => Promise<T>) => uow.write(scope(), work);

const serviceWith = (
  modules: ModuleDraft[] = [quietFixture],
  extra: { timeoutMs?: number; logger?: typeof noopLogger } = {},
) =>
  createContextPanelService({
    uow,
    registry: buildRegistry(modules, PLATFORM_EVENTS),
    provider: { modelKey: null },
    settings: { similarThreshold: 0.8 },
    logger: noopLogger,
    ...extra,
  });

const page = (title: string, body = '', inSpace = spaceId) =>
  write(async (tx) => {
    const node = await tree.create(tx, {
      kind: 'fixture.item',
      spaceId: inSpace,
      parentId: null,
      title,
      icon: null,
      placement: 'last',
    });
    await sql`insert into public.fixture_item_texts (owner_id, entity_id, aliases, body)
              values (${ownerA}, ${node.id}, '{}'::text[], ${body})`.execute(sqlFor(tx));
    await indexer.index(tx, node.id);
    return node.id;
  });

const add = (input: Partial<AddTriggerInput> & Pick<AddTriggerInput, 'entityId' | 'type' | 'value'>) =>
  write((tx) => triggers.add(tx, { severity: 'info', message: null, ...input }));

const link = (sourceId: string, targetId: string) =>
  write((tx) =>
    links.sync(tx, {
      sourceId,
      spaceId,
      refs: [{ targetId, targetTitle: 'tautan', kind: 'wikilink', snippet: '' }],
    }),
  );

const titles = (entries: readonly ContextEntry[]) => entries.map((entry) => entry.entity.title);

beforeAll(async () => {
  ({ urls, ownerA } = await createTwoOwnerDatabase({ extraSets: [fixtureMigrations] }));
  db = createDatabase({ connectionString: urls.app, applicationName: 'context-panel-test', max: 8 });
  uow = createOwnerUnitOfWork(db);
});

afterAll(async () => {
  await db.destroy();
});

beforeEach(async () => {
  const client = new pg.Client({ connectionString: urls.migrator });
  await client.connect();
  try {
    await client.query('DELETE FROM public.entities');
    await client.query('DELETE FROM public.spaces');
    await client.query('DELETE FROM public.tags');
  } finally {
    await client.end();
  }
  spaceId = (await write((tx) => spaces.create(tx, { name: 'Kerja', icon: null }))).id;
});

describe('ContextPanelService', () => {
  it('merges the reasons of one page from several sources and keeps the highest score', async () => {
    const open = await page('Rilis');
    const [deploy] = await write((tx) => tags.setForEntity(tx, open, ['deploy']));
    const checklist = await page('Checklist deploy');
    await add({ entityId: checklist, type: 'tag', value: deploy?.id ?? '' });
    await link(checklist, open);

    const panel = await serviceWith().forEntity(scope(), open);

    expect(panel).toEqual({
      warnings: [],
      degraded: [],
      related: [
        {
          entity: {
            id: checklist,
            kind: 'fixture.item',
            title: 'Checklist deploy',
            icon: null,
            spaceSlug: 'kerja',
            spaceName: 'Kerja',
            summary: null,
          },
          reasons: ['Aturan: tag deploy', 'Menautkan ke sini'],
          score: 3,
          severity: 'info',
          message: null,
        },
      ],
    });
  });

  it('feeds the sources the title, body, tags and space of the page', async () => {
    const open = await page('Rilis Jumat', 'naik ke prod sore ini');
    const [deploy] = await write((tx) => tags.setForEntity(tx, open, ['deploy']));
    let seen: ContextSubject | null = null;
    const probe = defineModule({
      id: 'probe',
      contextSources: [
        defineContextSource({
          id: 'probe.subject',
          related: async (subject) => {
            seen = subject;
            return [];
          },
        }),
      ],
    });

    await serviceWith([quietFixture, probe]).forEntity(scope(), open.toUpperCase());

    expect(seen).toEqual({
      entity: { id: open, kind: 'fixture.item' },
      title: 'Rilis Jumat',
      text: 'naik ke prod sore ini',
      tagIds: [deploy?.id],
      spaceId,
    });
  });

  it('puts warning rules in warnings with their message and the rest in related, at most ten', async () => {
    const open = await page('Rilis', 'prod');
    const names = Array.from({ length: 12 }, (_, index) => `Info ${String(index).padStart(2, '0')}`);
    for (const name of [...names].reverse()) {
      await add({ entityId: await page(name), type: 'keyword', value: 'prod' });
    }
    for (let index = 6; index >= 0; index -= 1) {
      const id = await page(`Awas ${index}`);
      await add({ entityId: id, type: 'keyword', value: 'prod', severity: 'warning', message: `pesan ${index}` });
    }

    const panel = await serviceWith().forEntity(scope(), open);

    expect(titles(panel.warnings)).toEqual(['Awas 0', 'Awas 1', 'Awas 2', 'Awas 3', 'Awas 4']);
    expect(panel.warnings[0]).toMatchObject({ severity: 'warning', message: 'pesan 0' });
    expect(titles(panel.related)).toEqual(names.slice(0, 10));
  });

  it('a page that is linked and named by a warning rule appears once, as a warning', async () => {
    const open = await page('Rilis', 'prod');
    const guard = await page('Baca dulu');
    await add({ entityId: guard, type: 'keyword', value: 'rilis', message: 'catatan biasa' });
    clock.advance(1);
    await add({ entityId: guard, type: 'keyword', value: 'prod', severity: 'warning', message: 'jangan lewati' });
    await link(open, guard);

    const panel = await serviceWith().forEntity(scope(), open);

    expect(panel.related).toEqual([]);
    expect(panel.warnings).toHaveLength(1);
    expect(panel.warnings[0]).toMatchObject({
      reasons: ['Aturan: kata kunci rilis', 'Aturan: kata kunci prod', 'Ditautkan dari sini'],
      severity: 'warning',
      message: 'jangan lewati',
    });
  });

  it('keeps the message of an info rule, and never gives a warning the message of an info rule', async () => {
    const open = await page('Rilis', 'prod');
    const info = await page('A info');
    await add({ entityId: info, type: 'keyword', value: 'prod', message: 'lihat juga' });
    const silent = await page('B awas');
    await add({ entityId: silent, type: 'keyword', value: 'rilis', message: 'bukan untuk banner' });
    await add({ entityId: silent, type: 'keyword', value: 'prod', severity: 'warning' });

    const panel = await serviceWith().forEntity(scope(), open);

    expect(panel.related[0]?.message).toBe('lihat juga');
    expect(panel.warnings[0]?.message).toBeNull();
  });

  it('a failing or slow source is reported in degraded and the panel still loads', async () => {
    const open = await page('Rilis', 'prod');
    await add({ entityId: await page('Aturan'), type: 'keyword', value: 'prod' });
    const boom = defineModule({
      id: 'boom',
      contextSources: [
        defineContextSource({ id: 'boom.source', related: () => Promise.reject(new Error('boom')) }),
      ],
    });
    const slow = defineModule({
      id: 'slow',
      contextSources: [
        defineContextSource({
          id: 'slow.source',
          related: async (_subject, tx) => {
            await sql`select pg_sleep(1)`.execute(sqlFor(tx));
            return [];
          },
        }),
      ],
    });

    const panel = await serviceWith([quietFixture, boom, slow], { timeoutMs: 200 }).forEntity(scope(), open);

    expect(panel.degraded).toEqual(['boom.source', 'slow.source']);
    expect(titles(panel.related)).toEqual(['Aturan']);
  });

  it('never logs the keyword or the page text', async () => {
    const open = await page(`Judul ${SENTINEL}`, `isi ${SENTINEL}`);
    await add({ entityId: await page('Aturan'), type: 'keyword', value: SENTINEL });
    const leaky = defineModule({
      id: 'leaky',
      contextSources: [
        defineContextSource({
          id: 'leaky.source',
          related: (subject) => Promise.reject(new Error(`could not read ${subject.title} ${subject.text}`)),
        }),
      ],
    });
    const destination = createMemoryDestination();
    const logger = createLogger({ level: 'debug', service: 'test', destination });

    const panel = await serviceWith([quietFixture, leaky], { logger }).forEntity(scope(), open);

    expect(titles(panel.related)).toEqual(['Aturan']);
    expect(destination.lines()).toHaveLength(1);
    expect(JSON.parse(destination.lines()[0] ?? '')).toMatchObject({
      msg: 'context source failed',
      sourceId: 'leaky.source',
      errorCode: 'error',
    });
    expect(destination.text()).not.toContain(SENTINEL);
  });

  it('returns an empty panel for a page in the Trash or one that does not exist', async () => {
    const open = await page('Rilis', 'prod');
    await add({ entityId: await page('Aturan'), type: 'keyword', value: 'prod' });
    await write((tx) => tree.trash(tx, open));
    const service = serviceWith();
    const empty = { warnings: [], related: [], degraded: [] };

    expect(await service.forEntity(scope(), open)).toEqual(empty);
    expect(await service.forEntity(scope(), crypto.randomUUID())).toEqual(empty);
  });

  it('forText runs keyword rules only', async () => {
    const target = await page('Rilis');
    const byKeyword = await page('Aturan kata');
    const bySpace = await page('Aturan space');
    await add({ entityId: byKeyword, type: 'keyword', value: 'prod' });
    await add({ entityId: bySpace, type: 'space', value: spaceId });
    await add({ entityId: bySpace, type: 'entity', value: target });

    const panel = await serviceWith([fixtureModule]).forText(scope(), 'naik ke prod');

    expect(titles(panel.related)).toEqual(['Aturan kata']);
    expect(panel.degraded).toEqual([]);
  });

  it('shows what a module source contributes through the registry', async () => {
    const open = await page('Rilis');
    await page('Tetangga');

    const panel = await serviceWith([fixtureModule]).forEntity(scope(), open);

    expect(titles(panel.related)).toEqual(['Tetangga']);
    expect(panel.related[0]).toMatchObject({ reasons: ['Satu space (fixture)'], score: 1 });
  });
});
