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
let spaceA: string;
let entityA: string;
let position = 0;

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

// Runs as the migrator, which owns the tables, so only the constraint under test decides the outcome.
const insert = (table: string, row: Row) => {
  const columns = Object.keys(row);
  const slots = columns.map((_, index) => `$${index + 1}`);
  return run(urls.migrator, (q) =>
    q(`insert into public.${table} (${columns.join(', ')}) values (${slots.join(', ')})`, Object.values(row)),
  );
};

async function createEntity(): Promise<string> {
  const id = systemIds.uuidv7();
  position += 1;
  await insert('entities', {
    id,
    owner_id: ownerA,
    kind: 'test.item',
    space_id: spaceA,
    position: `a${String(position).padStart(3, '0')}`,
    title: 'T',
    created_at: new Date(),
    updated_at: new Date(),
  });
  return id;
}

const insertSchedule = (owner: string, entityId: string, values: Row = {}) =>
  insert('review_schedules', {
    id: systemIds.uuidv7(),
    owner_id: owner,
    entity_id: entityId,
    origin: 'manual',
    mode: 'once',
    due_on: '2026-12-11',
    created_at: new Date(),
    updated_at: new Date(),
    ...values,
  });

const insertAction = (owner: string, values: Row = {}) =>
  insert('briefing_actions', {
    owner_id: owner,
    day: '2026-12-11',
    item_key: 'inbox:2026-12-11',
    strategy_id: 'platform.inboxAging',
    action_id: 'open',
    entity_id: null,
    acted_at: new Date(),
    ...values,
  });

const insertTrigger = (owner: string, entityId: string, values: Row = {}) =>
  insert('context_triggers', {
    id: systemIds.uuidv7(),
    owner_id: owner,
    entity_id: entityId,
    trigger_type: 'keyword',
    trigger_value: 'deploy',
    severity: 'warning',
    message: null,
    created_at: new Date(),
    ...values,
  });

const TABLES = ['review_schedules', 'briefing_actions', 'context_triggers'] as const;

beforeAll(async () => {
  ({ urls, ownerA, ownerB } = await createTwoOwnerDatabase());
  spaceA = systemIds.uuidv7();
  await run(urls.migrator, (q) => q(`insert into public.entity_kinds (kind, module_id) values ('test.item', 'test')`));
  await insert('spaces', {
    id: spaceA,
    owner_id: ownerA,
    name: 'S',
    slug: 's',
    position: 'a0',
    created_at: new Date(),
    updated_at: new Date(),
  });
  entityA = await createEntity();
});

beforeEach(async () => {
  await run(urls.migrator, (q) => q(`truncate ${TABLES.map((t) => `public.${t}`).join(', ')}`));
});

describe('review schedules', () => {
  it.each([
    ['a field schedule that is not once', { origin: 'field:valid_until', mode: 'daily' }, 'review_schedules_field_once'],
    ['a step past the ladder', { mode: 'spaced', step: 8 }, 'review_schedules_step_check'],
    ['a clock time on a daily schedule', { mode: 'daily', remind_at_time: '09:00' }, 'review_schedules_time_once'],
    ['an acknowledgement on a once schedule', { acknowledged_on: '2026-12-11' }, 'review_schedules_ack_daily'],
    ['a ladder step outside spaced mode', { step: 2 }, 'review_schedules_step_spaced'],
    ['an active mute', { origin: 'rediscover_mute', status: 'active', notify: false }, 'review_schedules_mute_shape'],
    ['a mute that notifies', { origin: 'rediscover_mute', status: 'done', notify: true }, 'review_schedules_mute_shape'],
    ['a malformed field origin', { origin: 'field:Bad' }, 'review_schedules_origin_check'],
    ['an unknown origin', { origin: 'import' }, 'review_schedules_origin_check'],
    ['an unknown mode', { mode: 'weekly' }, 'review_schedules_mode_check'],
  ])('refuses %s', async (_case, values, constraint) => {
    await expect(insertSchedule(ownerA, entityA, values)).rejects.toMatchObject({ code: '23514', constraint });
  });

  it.each([
    ['an acknowledged daily pin', { mode: 'daily', acknowledged_on: '2026-12-11' }],
    ['a timed reminder', { remind_at_time: '23:00' }],
    ['the last rung of the ladder', { mode: 'spaced', step: 7 }],
    ['a mute', { origin: 'rediscover_mute', status: 'done', notify: false }],
    ['a timed field reminder with a long key', { origin: `field:${'a'.repeat(64)}`, remind_at_time: '08:00' }],
  ])('accepts %s', async (_case, values) => {
    await expect(insertSchedule(ownerA, entityA, values)).resolves.toBeDefined();
  });

  it('allows one schedule per entity and origin, and a manual and a field schedule side by side', async () => {
    await insertSchedule(ownerA, entityA);
    await insertSchedule(ownerA, entityA, { origin: 'field:valid_until' });
    await expect(insertSchedule(ownerA, entityA)).rejects.toMatchObject({
      code: '23505',
      constraint: 'review_schedules_entity_origin_uk',
    });
  });
});

describe('briefing actions', () => {
  it('keeps one action per item per day', async () => {
    await insertAction(ownerA);
    await expect(insertAction(ownerA, { action_id: 'done' })).rejects.toMatchObject({
      code: '23505',
      constraint: 'briefing_actions_pkey',
    });
    await expect(insertAction(ownerA, { day: '2026-12-12' })).resolves.toBeDefined();
  });

  it('stores the longest contribution id and refuses malformed keys and action ids', async () => {
    const longest = `${'m'.repeat(16)}.${'s'.repeat(48)}`;
    await expect(insertAction(ownerA, { strategy_id: longest })).resolves.toBeDefined();
    await expect(insertAction(ownerA, { item_key: 'a:1', strategy_id: `${longest}x` })).rejects.toMatchObject({
      constraint: 'briefing_actions_strategy_id_check',
    });
    await expect(insertAction(ownerA, { item_key: 'Inbox:x' })).rejects.toMatchObject({
      constraint: 'briefing_actions_item_key_check',
    });
    await expect(insertAction(ownerA, { item_key: 'a:2', action_id: 'Done' })).rejects.toMatchObject({
      constraint: 'briefing_actions_action_id_check',
    });
  });
});

describe('context triggers', () => {
  it.each(['entity', 'tag', 'space'])('refuses a %s rule whose value is not an id', async (type) => {
    await expect(insertTrigger(ownerA, entityA, { trigger_type: type, trigger_value: 'deploy' })).rejects.toMatchObject({
      constraint: 'context_triggers_id_value',
    });
    await expect(
      insertTrigger(ownerA, entityA, { trigger_type: type, trigger_value: systemIds.uuidv7() }),
    ).resolves.toBeDefined();
  });

  it.each([
    ['an empty keyword', { trigger_value: '' }, 'context_triggers_trigger_value_check'],
    ['a keyword over 100 characters', { trigger_value: 'a'.repeat(101) }, 'context_triggers_trigger_value_check'],
    ['an unknown rule type', { trigger_type: 'url', trigger_value: systemIds.uuidv7() }, 'context_triggers_trigger_type_check'],
    ['an unknown severity', { severity: 'danger' }, 'context_triggers_severity_check'],
    ['an empty message', { message: '' }, 'context_triggers_message_check'],
  ])('refuses %s', async (_case, values, constraint) => {
    await expect(insertTrigger(ownerA, entityA, values)).rejects.toMatchObject({ code: '23514', constraint });
  });

  it('keeps one rule per entity, type and value', async () => {
    await insertTrigger(ownerA, entityA);
    await expect(insertTrigger(ownerA, entityA, { severity: 'info' })).rejects.toMatchObject({
      constraint: 'context_triggers_rule_uk',
    });
  });
});

describe('ownership', () => {
  it('schedules, actions and triggers leave with their entity on purge', async () => {
    const doomed = await createEntity();
    await insertSchedule(ownerA, doomed);
    await insertTrigger(ownerA, doomed);
    await insertAction(ownerA, { item_key: `once:${doomed}`, entity_id: doomed });
    await insertAction(ownerA);

    await run(urls.migrator, (q) => q('delete from public.entities where id = $1', [doomed]));

    const left = await run(urls.migrator, (q) =>
      q(`select (select count(*)::int from public.review_schedules) as schedules,
                (select count(*)::int from public.context_triggers) as triggers,
                (select array_agg(item_key) from public.briefing_actions) as actions`),
    );
    expect(left.rows).toEqual([{ schedules: 0, triggers: 0, actions: ['inbox:2026-12-11'] }]);
  });

  // A Trash purge runs one of these cascade lookups per entity and table while it holds the tree lock.
  it.each(TABLES)('the cascade lookup on %s is served by an index on entity_id', async (table) => {
    const plan = await run(urls.migrator, async (q) => {
      await q('BEGIN');
      try {
        await q('SET LOCAL enable_seqscan = off');
        const { rows } = await q(`EXPLAIN DELETE FROM ONLY public.${table} WHERE owner_id = $1 AND entity_id = $2`, [
          ownerA,
          systemIds.uuidv7(),
        ]);
        return rows.map((row: { 'QUERY PLAN': string }) => row['QUERY PLAN']).join('\n');
      } finally {
        await q('ROLLBACK');
      }
    });
    expect(plan).toMatch(/Index Cond: .*entity_id/);
  });

  it('no row can point at another owner entity', async () => {
    await expect(insertSchedule(ownerB, entityA)).rejects.toMatchObject({ constraint: 'review_schedules_entity_fk' });
    await expect(insertTrigger(ownerB, entityA)).rejects.toMatchObject({ constraint: 'context_triggers_entity_fk' });
    await expect(insertAction(ownerB, { entity_id: entityA })).rejects.toMatchObject({
      constraint: 'briefing_actions_entity_fk',
    });
  });

  it('owner B reads none of owner A rows in the three tables', async () => {
    await insertSchedule(ownerA, entityA);
    await insertTrigger(ownerA, entityA);
    await insertAction(ownerA, { entity_id: entityA });
    for (const table of TABLES) {
      const count = async (owner: string | null) =>
        (await asApp(owner, (q) => q(`select owner_id from public.${table}`))).rowCount;
      expect([await count(ownerA), await count(ownerB), await count(null)]).toEqual([1, 0, 0]);
    }
  });

  it.each([
    ['briefing_actions', `action_id = 'done'`],
    ['context_triggers', `severity = 'info'`],
  ])('cortex_app cannot rewrite a %s row', async (table, change) => {
    await expect(asApp(ownerA, (q) => q(`update public.${table} set ${change}`))).rejects.toMatchObject({ code: '42501' });
  });
});
