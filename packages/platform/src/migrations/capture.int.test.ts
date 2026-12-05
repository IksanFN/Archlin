import { systemIds } from '@archlin/kernel';
import { assertModuleMigrationContract, createTwoOwnerDatabase } from '@archlin/testing/db';
import type { TestDbUrls } from '@archlin/testing/db';
import pg from 'pg';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';

type Query = (text: string, params?: unknown[]) => Promise<pg.QueryResult>;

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

const SHA = 'a'.repeat(64);

let urls: TestDbUrls;
let ownerA: string;
let ownerB: string;

interface ItemOverrides {
  status?: string;
  snoozedUntil?: Date | null;
  triagedAt?: Date | null;
  discardedAt?: Date | null;
  clientCaptureId?: string;
  resultEntityId?: string | null;
  rawText?: string;
  url?: string | null;
  sourceLabel?: string | null;
  parsed?: string;
}

// Runs as the migrator, which owns the tables, so only the constraint under test decides the outcome.
async function insertItem(owner: string, overrides: ItemOverrides = {}): Promise<string> {
  const id = systemIds.uuidv7();
  await run(urls.migrator, (q) =>
    q(
      `insert into public.inbox_items
         (id, owner_id, source_adapter, raw_text, url, source_label, parsed, status, snoozed_until, result_entity_id,
          client_capture_id, request_hash, created_at, triaged_at, discarded_at)
       values ($1, $2, 'quick', $3, $4, $5, $6, $7, $8, $9, $10, $11, now(), $12, $13)`,
      [
        id,
        owner,
        overrides.rawText ?? 'isi',
        overrides.url ?? null,
        overrides.sourceLabel ?? null,
        overrides.parsed ?? '{"format":"plain"}',
        overrides.status ?? 'new',
        overrides.snoozedUntil ?? null,
        overrides.resultEntityId ?? null,
        overrides.clientCaptureId ?? systemIds.uuidv7(),
        SHA,
        overrides.triagedAt ?? null,
        overrides.discardedAt ?? null,
      ],
    ),
  );
  return id;
}

const insertBlob = (owner: string, sha256: string) =>
  run(urls.migrator, (q) =>
    q(`insert into public.blobs (owner_id, sha256, size, created_at) values ($1, $2, 3, now()) on conflict do nothing`, [
      owner,
      sha256,
    ]),
  );

const insertFile = (owner: string, itemId: string, sha256: string) =>
  run(urls.migrator, (q) =>
    q(
      `insert into public.inbox_item_files (id, owner_id, inbox_item_id, position, blob_sha256, filename, mime, size)
       values ($1, $2, $3, 0, $4, 'a.txt', 'text/plain', 3)`,
      [systemIds.uuidv7(), owner, itemId, sha256],
    ),
  );

beforeAll(async () => {
  ({ urls, ownerA, ownerB } = await createTwoOwnerDatabase());
});

beforeEach(async () => {
  await run(urls.migrator, (q) => q('delete from public.inbox_items'));
});

describe('inbox schema', () => {
  it('inbox tables pass the migration contract', async () => {
    await expect(assertModuleMigrationContract({ urls, namespace: 'platform', tablesCreated: [] })).resolves.toBeUndefined();
  });

  it('cortex_app sees only the owner inbox rows and none without app.owner_id', async () => {
    for (const owner of [ownerA, ownerB]) {
      await insertBlob(owner, SHA);
      await insertFile(owner, await insertItem(owner), SHA);
    }
    for (const table of ['inbox_items', 'inbox_item_files']) {
      const own = await asApp(ownerA, (q) => q(`select owner_id from public.${table}`));
      expect(own.rows).toEqual([{ owner_id: ownerA }]);
      const anonymous = await asApp(null, (q) => q(`select owner_id from public.${table}`));
      expect(anonymous.rowCount).toBe(0);
    }
  });

  it('cortex_app cannot rewrite a stored inbox file row', async () => {
    await expect(asApp(ownerA, (q) => q(`update public.inbox_item_files set filename = 'b.txt'`))).rejects.toMatchObject({
      code: '42501',
    });
  });

  it.each([
    ['client_capture_id', `'${'0'.repeat(8)}-0000-7000-8000-000000000000'`],
    ['request_hash', `'${'b'.repeat(64)}'`],
    ['source_adapter', `'api'`],
    ['created_at', 'now()'],
  ])('cortex_app cannot rewrite %s, which answers a retry or records where a capture came from', async (column, value) => {
    await insertItem(ownerA);
    await expect(asApp(ownerA, (q) => q(`update public.inbox_items set ${column} = ${value}`))).rejects.toMatchObject({
      code: '42501',
    });
  });

  it('cortex_app can still move an item through its states and edit its label', async () => {
    const item = await insertItem(ownerA);
    await expect(
      asApp(ownerA, (q) =>
        q(`update public.inbox_items set source_label = 'Grup', status = 'discarded', discarded_at = now() where id = $1`, [item]),
      ),
    ).resolves.toMatchObject({ rowCount: 1 });
  });

  it('client_capture_id is unique per owner, not globally', async () => {
    const key = systemIds.uuidv7();
    await insertItem(ownerA, { clientCaptureId: key });
    await expect(insertItem(ownerA, { clientCaptureId: key })).rejects.toMatchObject({ code: '23505' });
    await expect(insertItem(ownerB, { clientCaptureId: key })).resolves.toEqual(expect.any(String));
  });

  it.each([
    ['snoozed without snoozed_until', { status: 'snoozed' }],
    ['new with snoozed_until', { status: 'new', snoozedUntil: new Date() }],
    ['triaged without triaged_at', { status: 'triaged' }],
    ['discarded without discarded_at', { status: 'discarded' }],
    ['new with discarded_at', { status: 'new', discardedAt: new Date() }],
  ])('status columns stay consistent: rejects %s', async (_case, overrides) => {
    await expect(insertItem(ownerA, overrides)).rejects.toMatchObject({ code: '23514' });
  });

  it('a file row cannot point at another owner item or a missing blob', async () => {
    await insertBlob(ownerB, SHA);
    const itemOfA = await insertItem(ownerA);
    await expect(insertFile(ownerB, itemOfA, SHA)).rejects.toMatchObject({ code: '23503', constraint: 'inbox_item_files_item_fk' });
    await expect(insertFile(ownerA, itemOfA, 'b'.repeat(64))).rejects.toMatchObject({
      code: '23503',
      constraint: 'inbox_item_files_blob_fk',
    });
  });

  it.each([
    ['text', { rawText: 'isi' }],
    ['a url', { rawText: '', url: 'https://x.id/a' }],
    ['a parsed chat', { rawText: '', parsed: '{"format":"whatsapp","messages":[]}' }],
  ])('a triaged row cannot keep %s', async (_case, overrides) => {
    await expect(insertItem(ownerA, { status: 'triaged', triagedAt: new Date(), ...overrides })).rejects.toMatchObject({
      code: '23514',
      constraint: 'inbox_items_triaged_cleared',
    });
  });

  it('a triaged row keeps its source label, which the source suggestions still read', async () => {
    await expect(insertItem(ownerA, { status: 'triaged', triagedAt: new Date(), rawText: '', sourceLabel: 'Grup WA' })).resolves.toBeDefined();
  });

  // Every deleted entity runs this ON DELETE SET NULL lookup, under the tree lock of a Trash purge.
  it('the lookup an entity delete runs on inbox_items is served by an index on result_entity_id', async () => {
    const plan = await run(urls.migrator, async (q) => {
      await q('BEGIN');
      try {
        await q('SET LOCAL enable_seqscan = off');
        const { rows } = await q(
          `EXPLAIN UPDATE ONLY public.inbox_items SET result_entity_id = NULL WHERE owner_id = $1 AND result_entity_id = $2`,
          [ownerA, systemIds.uuidv7()],
        );
        return rows.map((row: { 'QUERY PLAN': string }) => row['QUERY PLAN']).join('\n');
      } finally {
        await q('ROLLBACK');
      }
    });
    expect(plan).toMatch(/Index Cond: .*result_entity_id/);
  });

  it('purging the result entity nulls result_entity_id and keeps the inbox row', async () => {
    const space = systemIds.uuidv7();
    const entity = systemIds.uuidv7();
    await run(urls.migrator, async (q) => {
      await q(`insert into public.entity_kinds (kind, module_id) values ('test.item', 'test') on conflict do nothing`);
      await q(
        `insert into public.spaces (id, owner_id, name, slug, position, created_at, updated_at)
         values ($1, $2, 'S', 's', 'a0', now(), now())`,
        [space, ownerA],
      );
      await q(
        `insert into public.entities (id, owner_id, kind, space_id, position, title, created_at, updated_at)
         values ($1, $2, 'test.item', $3, 'a0', 'T', now(), now())`,
        [entity, ownerA, space],
      );
    });
    const item = await insertItem(ownerA, { status: 'triaged', triagedAt: new Date(), resultEntityId: entity, rawText: '' });

    await run(urls.migrator, (q) => q('delete from public.entities where id = $1', [entity]));

    const { rows } = await run(urls.migrator, (q) =>
      q('select status, result_entity_id from public.inbox_items where id = $1', [item]),
    );
    expect(rows).toEqual([{ status: 'triaged', result_entity_id: null }]);
  });
});
