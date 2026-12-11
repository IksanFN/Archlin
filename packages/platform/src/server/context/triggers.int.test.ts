import { createDatabase, createOwnerUnitOfWork } from '@archlin/db/runtime';
import { buildRegistry, ConflictError, NotFoundError, systemIds, ValidationError } from '@archlin/kernel';
import type { ContextSubject, ReadTx, RelatedItem, WriteTx } from '@archlin/kernel';
import { issueOwnerScope } from '@archlin/kernel/trusted';
import { createTwoOwnerDatabase } from '@archlin/testing/db';
import type { TestDbUrls } from '@archlin/testing/db';
import { FakeClock } from '@archlin/testing/fakes';
import { fixtureMigrations, fixtureModule } from '@archlin/testing/fixture-module';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { CONTEXT_TRIGGERS_PER_ENTITY_MAX } from '../../contracts';
import type { AddTriggerInput } from '../../contracts';
import { createSpaceService, createTagService, createTreeService } from '../entities';
import { createEventPublisher } from '../events';
import { PLATFORM_EVENTS } from '../platform-events';
import { createExplicitTriggerSource, EXPLICIT_TRIGGER_SCORE } from './sources/explicit-trigger';
import { createTriggerService } from './trigger-service';

const clock = new FakeClock(new Date('2026-12-11T01:00:00.000Z'));
const registry = buildRegistry([fixtureModule], PLATFORM_EVENTS);
const publisher = createEventPublisher({ registry, ids: systemIds, clock });
const spaces = createSpaceService({ registry, ids: systemIds, clock });
const tree = createTreeService({ registry, publisher, clock, ids: systemIds });
const tags = createTagService({ tree, ids: systemIds, clock });
const triggers = createTriggerService({ clock, ids: systemIds });
const source = createExplicitTriggerSource();

let urls: TestDbUrls;
let ownerA: string;
let ownerB: string;
let db: ReturnType<typeof createDatabase>;
let uow: ReturnType<typeof createOwnerUnitOfWork>;
let spaceId: string;
let otherSpaceId: string;

const write = <T>(work: (tx: WriteTx) => Promise<T>) => uow.write(issueOwnerScope(ownerA), work);
const read = <T>(work: (tx: ReadTx) => Promise<T>) => uow.read(issueOwnerScope(ownerA), work);

const page = async (title: string, inSpace = otherSpaceId): Promise<string> =>
  (
    await write((tx) =>
      tree.create(tx, { kind: 'fixture.item', spaceId: inSpace, parentId: null, title, icon: null, placement: 'last' }),
    )
  ).id;

const tagOn = async (entityId: string, name: string): Promise<string> => {
  const [tag] = await write((tx) => tags.setForEntity(tx, entityId, [name]));
  if (!tag) throw new Error('tag was not created');
  return tag.id;
};

const add = (input: Partial<AddTriggerInput> & Pick<AddTriggerInput, 'entityId' | 'type' | 'value'>) =>
  write((tx) => triggers.add(tx, { severity: 'info', message: null, ...input }));

const subject = (parts: Partial<ContextSubject> = {}): ContextSubject => ({
  entity: null,
  title: '',
  text: '',
  tagIds: [],
  spaceId: null,
  ...parts,
});

const related = (value: ContextSubject): Promise<RelatedItem[]> => read((tx) => source.related(value, tx));
const reasonsByEntity = async (value: ContextSubject) =>
  Object.fromEntries((await related(value)).map((item) => [item.entityId, item.reason]));

const asMigrator = async (statement: string, values: unknown[] = []): Promise<void> => {
  const client = new pg.Client({ connectionString: urls.migrator });
  await client.connect();
  try {
    await client.query(statement, values);
  } finally {
    await client.end();
  }
};

beforeAll(async () => {
  ({ urls, ownerA, ownerB } = await createTwoOwnerDatabase({ extraSets: [fixtureMigrations] }));
  db = createDatabase({ connectionString: urls.app, applicationName: 'context-triggers-test', max: 4 });
  uow = createOwnerUnitOfWork(db);
});

afterAll(async () => {
  await db.destroy();
});

beforeEach(async () => {
  await asMigrator('DELETE FROM public.entities');
  await asMigrator('DELETE FROM public.spaces');
  await asMigrator('DELETE FROM public.tags');
  spaceId = (await write((tx) => spaces.create(tx, { name: 'Kerja', icon: null }))).id;
  otherSpaceId = (await write((tx) => spaces.create(tx, { name: 'Aturan', icon: null }))).id;
});

describe('explicit trigger source', () => {
  it('shows the rule page when the open page has the tag, sits in the space, is the chosen page, or mentions the keyword', async () => {
    const open = await page('Rilis Jumat', spaceId);
    const deploy = await tagOn(open, 'deploy');
    const byTag = await page('Aturan tag');
    const bySpace = await page('Aturan space');
    const byEntity = await page('Aturan halaman');
    const byKeyword = await page('Aturan kata');
    const unrelated = await page('Aturan lain');
    await add({ entityId: byTag, type: 'tag', value: deploy });
    await add({ entityId: bySpace, type: 'space', value: spaceId });
    await add({ entityId: byEntity, type: 'entity', value: open });
    await add({ entityId: byKeyword, type: 'keyword', value: 'Naik ke Prod' });
    await add({ entityId: unrelated, type: 'keyword', value: 'rollback' });

    const found = await related(
      subject({
        entity: { id: open, kind: 'fixture.item' },
        title: 'Rilis Jumat',
        text: 'sore ini naik ke prod',
        tagIds: [deploy],
        spaceId,
      }),
    );

    expect(Object.fromEntries(found.map((item) => [item.entityId, item.reason]))).toEqual({
      [byTag]: 'Aturan: tag deploy',
      [bySpace]: 'Aturan: space Kerja',
      [byEntity]: 'Aturan: halaman ini',
      [byKeyword]: 'Aturan: kata kunci Naik ke Prod',
    });
    expect(found.every((item) => item.score === EXPLICIT_TRIGGER_SCORE)).toBe(true);
  });

  it('matches a keyword that appears only in the title', async () => {
    const rule = await page('Checklist');
    await add({ entityId: rule, type: 'keyword', value: 'rilis' });
    expect(await reasonsByEntity(subject({ title: 'Rilis Jumat' }))).toEqual({ [rule]: 'Aturan: kata kunci rilis' });
  });

  it('never returns the page itself and never applies its own rules to it', async () => {
    const open = await page('Deploy', spaceId);
    const deploy = await tagOn(open, 'deploy');
    await add({ entityId: open, type: 'tag', value: deploy });
    await add({ entityId: open, type: 'space', value: spaceId });
    await add({ entityId: open, type: 'keyword', value: 'deploy' });

    expect(
      await related(
        subject({ entity: { id: open, kind: 'fixture.item' }, title: 'Deploy', tagIds: [deploy], spaceId }),
      ),
    ).toEqual([]);
  });

  it('a keyword rule matches a text-only subject, the other kinds do not', async () => {
    const target = await page('Rilis', spaceId);
    const deploy = await tagOn(target, 'deploy');
    const byKeyword = await page('Aturan kata');
    const others = await page('Aturan lain');
    await add({ entityId: byKeyword, type: 'keyword', value: 'prod' });
    await add({ entityId: others, type: 'tag', value: deploy });
    await add({ entityId: others, type: 'space', value: spaceId });
    await add({ entityId: others, type: 'entity', value: target });

    expect(await reasonsByEntity(subject({ text: 'deploy ke prod' }))).toEqual({
      [byKeyword]: 'Aturan: kata kunci prod',
    });
  });

  it('carries severity and message of the rule', async () => {
    const warning = await page('Peringatan');
    const info = await page('Info');
    await add({ entityId: warning, type: 'keyword', value: 'prod', severity: 'warning', message: 'Baca dulu' });
    await add({ entityId: info, type: 'keyword', value: 'prod' });

    const found = await related(subject({ text: 'prod' }));

    expect(found).toEqual([
      {
        entityId: warning,
        reason: 'Aturan: kata kunci prod',
        score: EXPLICIT_TRIGGER_SCORE,
        severity: 'warning',
        message: 'Baca dulu',
      },
      { entityId: info, reason: 'Aturan: kata kunci prod', score: EXPLICIT_TRIGGER_SCORE, severity: 'info' },
    ]);
  });

  it('skips the rules of a page that is in the Trash', async () => {
    const rule = await page('Aturan');
    await add({ entityId: rule, type: 'keyword', value: 'prod' });
    await write((tx) => tree.trash(tx, rule));
    expect(await related(subject({ text: 'prod' }))).toEqual([]);
  });
});

describe('TriggerService', () => {
  it('add refuses a self rule, an unknown tag, the 21st rule and a duplicate', async () => {
    const owner = await page('Aturan');
    const gone = await page('Terbuang');
    await write((tx) => tree.trash(tx, gone));

    await expect(add({ entityId: owner, type: 'entity', value: owner.toUpperCase() })).rejects.toMatchObject({
      code: 'trigger_self',
    });
    for (const type of ['entity', 'tag', 'space'] as const) {
      await expect(add({ entityId: owner, type, value: crypto.randomUUID() })).rejects.toMatchObject({
        code: 'trigger_target_not_found',
      });
    }
    await expect(add({ entityId: owner, type: 'entity', value: gone })).rejects.toMatchObject({
      code: 'trigger_target_not_found',
    });
    await expect(add({ entityId: gone, type: 'keyword', value: 'prod' })).rejects.toBeInstanceOf(ConflictError);
    await expect(add({ entityId: crypto.randomUUID(), type: 'keyword', value: 'prod' })).rejects.toBeInstanceOf(
      NotFoundError,
    );

    await add({ entityId: owner, type: 'keyword', value: 'prod' });
    await expect(add({ entityId: owner, type: 'keyword', value: 'prod' })).rejects.toMatchObject({
      code: 'trigger_exists',
    });
    for (let index = 1; index < CONTEXT_TRIGGERS_PER_ENTITY_MAX; index += 1) {
      await add({ entityId: owner, type: 'keyword', value: `kata ${index}` });
    }
    await expect(add({ entityId: owner, type: 'keyword', value: 'satu lagi' })).rejects.toBeInstanceOf(ValidationError);
    await expect(add({ entityId: owner, type: 'keyword', value: 'satu lagi' })).rejects.toMatchObject({
      code: 'too_many_triggers',
    });
  });

  it('two adds at once cannot pass the limit', async () => {
    const owner = await page('Aturan');
    for (let index = 1; index < CONTEXT_TRIGGERS_PER_ENTITY_MAX; index += 1) {
      await add({ entityId: owner, type: 'keyword', value: `kata ${index}` });
    }

    const results = await Promise.allSettled([
      add({ entityId: owner, type: 'keyword', value: 'pertama' }),
      add({ entityId: owner, type: 'keyword', value: 'kedua' }),
    ]);

    expect(results.map((result) => result.status).sort()).toEqual(['fulfilled', 'rejected']);
    expect(await read((tx) => triggers.forEntity(tx, owner))).toHaveLength(CONTEXT_TRIGGERS_PER_ENTITY_MAX);
  });

  it('stores ids in lowercase, so an uppercase id from a client still matches', async () => {
    const open = await page('Rilis', spaceId);
    const rule = await page('Aturan');
    const view = await add({ entityId: rule.toUpperCase(), type: 'space', value: spaceId.toUpperCase() });

    expect(view).toMatchObject({ type: 'space', value: spaceId, valueLabel: 'Kerja' });
    expect(await reasonsByEntity(subject({ entity: { id: open, kind: 'fixture.item' }, spaceId }))).toEqual({
      [rule]: 'Aturan: space Kerja',
    });
  });

  it('forEntity names values with the current tag, space and page, and null when they are gone', async () => {
    const owner = await page('Aturan');
    const target = await page('Judul lama', spaceId);
    const tagged = await tagOn(target, 'deploy');
    const empty = (await write((tx) => spaces.create(tx, { name: 'Sementara', icon: null }))).id;
    await add({ entityId: owner, type: 'entity', value: target });
    clock.advance(1);
    await add({ entityId: owner, type: 'tag', value: tagged });
    clock.advance(1);
    await add({ entityId: owner, type: 'space', value: empty, severity: 'warning', message: 'Baca' });
    clock.advance(1);
    await add({ entityId: owner, type: 'keyword', value: 'prod' });
    await write((tx) => tree.setTitle(tx, target, 'Judul baru'));

    const labels = async () => (await read((tx) => triggers.forEntity(tx, owner))).map((view) => view.valueLabel);
    expect(await labels()).toEqual(['Judul baru', 'deploy', 'Sementara', null]);
    expect((await read((tx) => triggers.forEntity(tx, owner)))[2]).toEqual({
      id: expect.any(String),
      type: 'space',
      value: empty,
      valueLabel: 'Sementara',
      severity: 'warning',
      message: 'Baca',
      createdAt: expect.any(String),
    });

    await write((tx) => tree.trash(tx, target));
    await asMigrator('DELETE FROM public.tags WHERE id = $1', [tagged]);
    await asMigrator('DELETE FROM public.spaces WHERE id = $1', [empty]);
    expect(await labels()).toEqual([null, null, null, null]);
  });

  it('remove deletes one rule and refuses an id that is not there', async () => {
    const owner = await page('Aturan');
    const first = await add({ entityId: owner, type: 'keyword', value: 'prod' });
    await add({ entityId: owner, type: 'keyword', value: 'rilis' });

    await write((tx) => triggers.remove(tx, { triggerId: first.id }));

    expect((await read((tx) => triggers.forEntity(tx, owner))).map((view) => view.value)).toEqual(['rilis']);
    await expect(write((tx) => triggers.remove(tx, { triggerId: first.id }))).rejects.toMatchObject({
      code: 'trigger_not_found',
    });
  });

  it('owner B can neither see nor remove owner A rules', async () => {
    const owner = await page('Aturan');
    const view = await add({ entityId: owner, type: 'keyword', value: 'prod' });
    const asB = issueOwnerScope(ownerB);

    expect(await uow.read(asB, (tx) => triggers.forEntity(tx, owner))).toEqual([]);
    expect(await uow.read(asB, (tx) => source.related(subject({ text: 'prod' }), tx))).toEqual([]);
    await expect(uow.write(asB, (tx) => triggers.remove(tx, { triggerId: view.id }))).rejects.toMatchObject({
      code: 'trigger_not_found',
    });
    await expect(
      uow.write(asB, (tx) =>
        triggers.add(tx, { entityId: owner, type: 'keyword', value: 'prod', severity: 'info', message: null }),
      ),
    ).rejects.toMatchObject({ code: 'entity_not_found' });
  });
});
