import { createHash } from 'node:crypto';
import { ownerOf, sqlFor } from '@archlin/db/scoped';
import type { Clock, KindLookup, SearchDocument, WriteTx } from '@archlin/kernel';
import { sql } from 'kysely';
import type { EntitiesDatabase } from '../entities';
import type { SearchDatabase } from './schema';
import { boundSearchDocument, stripControlChars } from './text-bounds';

export type IndexOutcome = 'indexed' | 'unchanged' | 'removed' | 'not_searchable';

export interface SearchIndexer {
  index(tx: WriteTx, entityId: string): Promise<IndexOutcome>;
  markStale(tx: WriteTx, entityIds: readonly string[]): Promise<number>;
  requestReindexAll(tx: WriteTx): Promise<number>;
}

type IndexDatabase = EntitiesDatabase & SearchDatabase;

function sha256(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

// Only the keyword text is cut; the embedding hash sees every character, so an edit past the cut still re-embeds.
function embeddingHash(doc: SearchDocument): string {
  return sha256([
    stripControlChars(doc.title),
    doc.aliases.map(stripControlChars),
    stripControlChars(doc.contextText),
    stripControlChars(doc.bodyText),
  ]);
}

export function createSearchIndexer(deps: { registry: KindLookup; clock: Clock }): SearchIndexer {
  const { registry, clock } = deps;

  async function remove(tx: WriteTx, entityId: string): Promise<'removed'> {
    await sqlFor<IndexDatabase>(tx).deleteFrom('search_documents').where('entity_id', '=', entityId).execute();
    return 'removed';
  }

  return {
    async index(tx, entityId) {
      const db = sqlFor<IndexDatabase>(tx);
      const entity = await db.selectFrom('entities').select(['id', 'kind']).where('id', '=', entityId).executeTakeFirst();
      if (entity === undefined) return remove(tx, entityId);
      const provider = registry.searchProviderFor(entity.kind);
      if (provider === undefined) return 'not_searchable';
      const document = await provider.toSearchDocument(entityId, tx);
      if (document === null) return remove(tx, entityId);

      const tagRows = await db.selectFrom('entity_tags').select('tag_id').where('entity_id', '=', entityId).orderBy('tag_id').execute();
      const facets = { noteTypeId: document.noteTypeId, tagIds: tagRows.map((row) => row.tag_id) };
      const bounded = boundSearchDocument(document);
      const textHash = embeddingHash(document);
      const docHash = sha256([bounded, facets]);
      const now = clock.now();

      // A new text hash asks for a new embedding and clears the retry state of the old one.
      const written = await sql<{ entity_id: string }>`
        insert into search_documents (
          owner_id, entity_id, kind, title, aliases_text, context_text, body_text, body_truncated, summary,
          facets, text_hash, doc_hash, indexed_at, embed_seq, embedded_seq, embed_requested_at
        ) values (
          ${ownerOf(tx)}, ${entity.id}, ${entity.kind}, ${bounded.title}, ${bounded.aliasesText}, ${bounded.contextText},
          ${bounded.bodyText}, ${bounded.bodyTruncated}, ${bounded.summary},
          ${JSON.stringify(facets)}::jsonb, ${textHash}, ${docHash}, ${now}, 1, 0, ${now}
        )
        on conflict (owner_id, entity_id) do update set
          kind = excluded.kind,
          title = excluded.title,
          aliases_text = excluded.aliases_text,
          context_text = excluded.context_text,
          body_text = excluded.body_text,
          body_truncated = excluded.body_truncated,
          summary = excluded.summary,
          facets = excluded.facets,
          text_hash = excluded.text_hash,
          doc_hash = excluded.doc_hash,
          keyword_stale = false,
          indexed_at = excluded.indexed_at,
          embed_seq = case when search_documents.text_hash is distinct from excluded.text_hash
            then search_documents.embed_seq + 1 else search_documents.embed_seq end,
          embed_requested_at = case when search_documents.text_hash is distinct from excluded.text_hash
            then excluded.embed_requested_at else search_documents.embed_requested_at end,
          embed_attempts = case when search_documents.text_hash is distinct from excluded.text_hash
            then 0 else search_documents.embed_attempts end,
          embed_error = case when search_documents.text_hash is distinct from excluded.text_hash
            then null else search_documents.embed_error end
        where search_documents.doc_hash is distinct from excluded.doc_hash
          or search_documents.text_hash is distinct from excluded.text_hash
          or search_documents.keyword_stale
        returning entity_id`.execute(db);
      return written.rows.length > 0 ? 'indexed' : 'unchanged';
    },

    async markStale(tx, entityIds) {
      if (entityIds.length === 0) return 0;
      const result = await sql`update search_documents set keyword_stale = true
                               where entity_id = any(${[...entityIds]}::uuid[])`.execute(sqlFor<IndexDatabase>(tx));
      return Number(result.numAffectedRows ?? 0);
    },

    async requestReindexAll(tx) {
      const result = await sql`update search_documents
                               set keyword_stale = true, embed_seq = embed_seq + 1, embed_requested_at = ${clock.now()},
                                   embed_attempts = 0, embed_error = null`.execute(sqlFor<IndexDatabase>(tx));
      return Number(result.numAffectedRows ?? 0);
    },
  };
}
