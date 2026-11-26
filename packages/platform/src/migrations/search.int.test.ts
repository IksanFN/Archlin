import { createDatabase, createOwnerUnitOfWork } from '@archlin/db/runtime';
import { sqlFor } from '@archlin/db/scoped';
import { buildRegistry, systemIds } from '@archlin/kernel';
import { issueOwnerScope } from '@archlin/kernel/trusted';
import { assertModuleMigrationContract, createTwoOwnerDatabase } from '@archlin/testing/db';
import type { TestDbUrls } from '@archlin/testing/db';
import { FakeClock } from '@archlin/testing/fakes';
import { fixtureMigrations, fixtureModule } from '@archlin/testing/fixture-module';
import { sql } from 'kysely';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  createEventPublisher,
  createSpaceService,
  createTreeService,
  PLATFORM_EVENTS,
} from '../server';
import type { SearchDatabase } from '../server';

const KIND = 'fixture.item';
const NOW = new Date('2026-11-17T12:00:00.000Z');
const HASH = 'a'.repeat(64);
const UNIT_VECTOR = `[1,${Array.from({ length: 383 }, () => 0).join(',')}]`;

const registry = buildRegistry([fixtureModule], PLATFORM_EVENTS);
const clock = new FakeClock(NOW);
const publisher = createEventPublisher({ registry, ids: systemIds, clock });
const spaces = createSpaceService({ registry, ids: systemIds, clock });
const tree = createTreeService({ registry, publisher, clock, ids: systemIds });

type SearchTable = 'search_documents' | 'search_chunks' | 'search_history';

interface DocInput {
  entityId?: string;
  title?: string;
  aliases_text?: string;
  context_text?: string;
  body_text?: string;
  summary?: string | null;
}

describe('search migration', () => {
  let urls: TestDbUrls;
  let ownerA: string;
  let ownerB: string;
  let db: ReturnType<typeof createDatabase>;
  let uow: ReturnType<typeof createOwnerUnitOfWork>;

  beforeAll(async () => {
    ({ urls, ownerA, ownerB } = await createTwoOwnerDatabase({ extraSets: [fixtureMigrations] }));
    db = createDatabase({ connectionString: urls.app, applicationName: 'search-migration-test', max: 4 });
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
    } finally {
      await client.end();
    }
  });

  const createEntity = async (ownerId: string, title = 'Item'): Promise<string> => {
    const scope = issueOwnerScope(ownerId);
    return uow.write(scope, async (tx) => {
      const space = await spaces.create(tx, { name: `Space ${systemIds.uuidv7().slice(0, 8)}`, icon: null });
      const node = await tree.create(tx, {
        kind: KIND,
        spaceId: space.id,
        parentId: null,
        title,
        icon: null,
        placement: 'last',
      });
      return node.id;
    });
  };

  const insertDoc = async (ownerId: string, input: DocInput = {}): Promise<string> => {
    const title = input.title ?? 'Item';
    const entityId = input.entityId ?? (await createEntity(ownerId, title));
    const scope = issueOwnerScope(ownerId);
    await uow.write(scope, async (tx) => {
      await sqlFor<SearchDatabase>(tx)
        .insertInto('search_documents')
        .values({
          owner_id: ownerId,
          entity_id: entityId,
          kind: KIND,
          title,
          aliases_text: input.aliases_text ?? '',
          context_text: input.context_text ?? '',
          body_text: input.body_text ?? '',
          body_truncated: false,
          summary: input.summary ?? null,
          facets: '{}',
          text_hash: HASH,
          doc_hash: HASH,
          indexed_at: NOW,
          embed_requested_at: NOW,
        })
        .execute();
    });
    return entityId;
  };

  const insertChunk = async (
    ownerId: string,
    input: { entityId?: string; embedding?: string; chunkIndex?: number } = {},
  ): Promise<string> => {
    const entityId = input.entityId ?? (await insertDoc(ownerId));
    const scope = issueOwnerScope(ownerId);
    await uow.write(scope, async (tx) => {
      await sqlFor<SearchDatabase>(tx)
        .insertInto('search_chunks')
        .values({
          owner_id: ownerId,
          entity_id: entityId,
          model_key: 'e5-small:1',
          chunk_index: input.chunkIndex ?? 0,
          heading_path: 'Root',
          text: 'chunk body',
          input_hash: HASH,
          embedding: input.embedding ?? UNIT_VECTOR,
          created_at: NOW,
        })
        .execute();
    });
    return entityId;
  };

  const insertHistory = async (ownerId: string, queryText = 'rollback'): Promise<string> => {
    const id = systemIds.uuidv7();
    const scope = issueOwnerScope(ownerId);
    await uow.write(scope, async (tx) => {
      await sqlFor<SearchDatabase>(tx)
        .insertInto('search_history')
        .values({
          id,
          owner_id: ownerId,
          query: queryText,
          created_at: NOW,
        })
        .execute();
    });
    return id;
  };

  const countAs = async (ownerId: string, table: SearchTable): Promise<number> => {
    const scope = issueOwnerScope(ownerId);
    return uow.read(scope, async (tx) => {
      const result = await sql<{ n: number }>`
        SELECT count(*)::int AS n FROM ${sql.table(`public.${table}`)}
      `.execute(sqlFor(tx));
      return result.rows[0]?.n ?? 0;
    });
  };

  const countWithoutOwner = async (table: SearchTable): Promise<number> => {
    const result = await sql<{ n: number }>`
      SELECT count(*)::int AS n FROM ${sql.table(`public.${table}`)}
    `.execute(db);
    return result.rows[0]?.n ?? 0;
  };

  const readDoc = async (ownerId: string, entityId: string) => {
    const scope = issueOwnerScope(ownerId);
    return uow.read(scope, (tx) =>
      sqlFor<SearchDatabase>(tx)
        .selectFrom('search_documents')
        .select(['title_key', 'fuzzy_text', 'tsv'])
        .where('entity_id', '=', entityId)
        .executeTakeFirstOrThrow(),
    );
  };

  const matches = async (ownerId: string, entityId: string, tsquerySql: string): Promise<boolean> => {
    const scope = issueOwnerScope(ownerId);
    return uow.read(scope, async (tx) => {
      const result = await sql<{ matched: boolean }>`
        SELECT (tsv @@ ${sql.raw(tsquerySql)}) AS matched
        FROM public.search_documents
        WHERE entity_id = ${entityId}::uuid
      `.execute(sqlFor(tx));
      return result.rows[0]?.matched ?? false;
    });
  };

  it('satisfies the module migration contract', async () => {
    await assertModuleMigrationContract({
      urls,
      namespace: 'platform',
      tablesCreated: ['search_documents', 'search_chunks', 'search_history'],
    });
  });

  it('each owner sees only their own search rows and no owner sees nothing', async () => {
    const entityA = await insertDoc(ownerA, { title: 'Doc A' });
    await insertChunk(ownerA, { entityId: entityA });
    await insertHistory(ownerA, 'query a');

    const entityB = await insertDoc(ownerB, { title: 'Doc B' });
    await insertChunk(ownerB, { entityId: entityB });
    await insertHistory(ownerB, 'query b');

    for (const table of ['search_documents', 'search_chunks', 'search_history'] as const) {
      expect(await countAs(ownerA, table)).toBe(1);
      expect(await countAs(ownerB, table)).toBe(1);
      expect(await countWithoutOwner(table)).toBe(0);
    }

    await expect(
      uow.write(issueOwnerScope(ownerB), async (tx) => {
        await sql`
          INSERT INTO public.search_history (id, owner_id, query, created_at)
          VALUES (${systemIds.uuidv7()}::uuid, ${ownerA}::uuid, 'stolen', ${NOW})
        `.execute(sqlFor(tx));
      }),
    ).rejects.toMatchObject({ code: '42501' });
  });

  it('generates title_key, fuzzy_text and a weighted tsv that ignores accents', async () => {
    const entityId = await insertDoc(ownerA, {
      title: 'Café Rollback',
      aliases_text: 'balikin db',
      summary: null,
      context_text: 'saat gagal',
      body_text: 'langkah',
    });

    const row = await readDoc(ownerA, entityId);
    expect(row.title_key).toBe('cafe rollback balikin db');
    expect(row.fuzzy_text).toBe('cafe rollback balikin db ');
    expect(await matches(ownerA, entityId, "to_tsquery('simple', public.f_unaccent('cafe:* & balik:*'))")).toBe(true);
    expect(await matches(ownerA, entityId, "to_tsquery('simple', 'cafe:A & gagal:B & langkah:C')")).toBe(true);
    expect(await matches(ownerA, entityId, "to_tsquery('simple', 'langkah:A')")).toBe(false);
  });

  it('a chunk with a wrong dimension is rejected', async () => {
    await expect(insertChunk(ownerA, { embedding: '[1,2,3]' })).rejects.toThrow(/expected 384 dimensions/);
  });

  it('purging the entity removes its document and chunks', async () => {
    const entityId = await insertDoc(ownerA, { title: 'To Purge' });
    await insertChunk(ownerA, { entityId });
    expect(await countAs(ownerA, 'search_documents')).toBe(1);
    expect(await countAs(ownerA, 'search_chunks')).toBe(1);

    await uow.write(issueOwnerScope(ownerA), async (tx) => {
      await sql`DELETE FROM public.entities WHERE id = ${entityId}::uuid`.execute(sqlFor(tx));
    });

    expect(await countAs(ownerA, 'search_documents')).toBe(0);
    expect(await countAs(ownerA, 'search_chunks')).toBe(0);
  });

  it('cortex_app may execute f_unaccent and create no functions', async () => {
    const client = new pg.Client({ connectionString: urls.super });
    await client.connect();
    try {
      const { rows } = await client.query<{
        app_execute: boolean;
        public_execute: boolean;
        app_create: boolean;
        chunks_update: boolean;
        history_update: boolean;
        docs_update: boolean;
      }>(`
        SELECT
          has_function_privilege('cortex_app', 'public.f_unaccent(text)', 'EXECUTE') AS app_execute,
          has_function_privilege('public', 'public.f_unaccent(text)', 'EXECUTE') AS public_execute,
          has_schema_privilege('cortex_app', 'public', 'CREATE') AS app_create,
          has_table_privilege('cortex_app', 'public.search_chunks', 'UPDATE') AS chunks_update,
          has_table_privilege('cortex_app', 'public.search_history', 'UPDATE') AS history_update,
          has_table_privilege('cortex_app', 'public.search_documents', 'UPDATE') AS docs_update
      `);
      expect(rows[0]).toEqual({
        app_execute: true,
        public_execute: false,
        app_create: false,
        chunks_update: false,
        history_update: false,
        docs_update: true,
      });
    } finally {
      await client.end();
    }
  });
});
