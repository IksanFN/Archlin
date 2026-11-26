import { sqlFor } from '@archlin/db/scoped';
import type { ReadTx, SearchDocument, SearchProvider } from '@archlin/kernel';
import type { EntitiesDatabase } from '@archlin/platform/server';
import { fieldSchemaSchema, isEmptyValue } from '../shared/field-schema';
import type { FieldDefinition } from '../shared/field-schema';
import { documentSections, parseDocument } from './document';
import { asRecord } from './page-writer';
import type { KnowledgeDatabase } from './schema';

type SearchReadDatabase = KnowledgeDatabase & EntitiesDatabase;

function dbOf(tx: ReadTx) {
  return sqlFor<SearchReadDatabase>(tx);
}

function nonEmpty(value: string | null): value is string {
  return value !== null && value.trim() !== '';
}

// One mapping for the keyword document and the chunks: a field the type hides from search never reaches either.
export function pageSearchFields(input: {
  properties: Record<string, unknown>;
  fieldSchema: readonly FieldDefinition[];
}): { context: string[]; body: string[] } {
  const context: string[] = [];
  const body: string[] = [];
  for (const field of input.fieldSchema) {
    const weight = field.searchWeight ?? 'C';
    if (weight === 'none') continue;
    const value = Object.hasOwn(input.properties, field.key) ? input.properties[field.key] : undefined;
    if (isEmptyValue(value)) continue;
    const text = typeof value === 'string' ? value.trim() : typeof value === 'number' ? String(value) : null;
    if (text === null) continue;
    (weight === 'B' ? context : body).push(text);
  }
  return { context, body };
}

interface PageParts {
  title: string;
  aliases: string[];
  summary: string | null;
  whenToUse: string | null;
  source: string | null;
  contentText: string;
  noteTypeId: string;
  fields: { context: string[]; body: string[] };
}

async function loadPage(tx: ReadTx, entityId: string): Promise<PageParts | null> {
  const row = await dbOf(tx)
    .selectFrom('kb_pages as p')
    .innerJoin('entities as e', (join) => join.onRef('e.id', '=', 'p.entity_id').onRef('e.owner_id', '=', 'p.owner_id'))
    .innerJoin('kb_note_types as t', (join) => join.onRef('t.id', '=', 'p.note_type_id').onRef('t.owner_id', '=', 'p.owner_id'))
    .select([
      'e.title',
      'p.aliases',
      'p.summary',
      'p.when_to_use',
      'p.source',
      'p.content_text',
      'p.properties',
      'p.note_type_id',
      't.field_schema',
    ])
    .where('p.entity_id', '=', entityId)
    .executeTakeFirst();
  if (row === undefined) return null;
  return {
    title: row.title,
    aliases: row.aliases,
    summary: row.summary,
    whenToUse: row.when_to_use,
    source: row.source,
    contentText: row.content_text,
    noteTypeId: row.note_type_id,
    // Zod optional keys include `| undefined`; FieldDefinition omits the property instead.
    fields: pageSearchFields({ properties: asRecord(row.properties), fieldSchema: fieldSchemaSchema.parse(row.field_schema) as FieldDefinition[] }),
  };
}

export const pageSearchProvider: SearchProvider = {
  async toSearchDocument(entityId, tx): Promise<SearchDocument | null> {
    const page = await loadPage(tx, entityId);
    if (page === null) return null;
    return {
      title: page.title,
      aliases: page.aliases,
      contextText: [page.summary, page.whenToUse, ...page.fields.context].filter(nonEmpty).join('\n'),
      bodyText: [page.contentText, page.source, ...page.fields.body].filter(nonEmpty).join('\n'),
      summary: page.summary,
      noteTypeId: page.noteTypeId,
    };
  },

  async toChunkSource(entityId, tx) {
    const page = await loadPage(tx, entityId);
    if (page === null) return null;
    const stored = await dbOf(tx).selectFrom('kb_pages').select('content').where('entity_id', '=', entityId).executeTakeFirst();
    if (stored === undefined) return null;
    const sections = documentSections(parseDocument(stored.content));
    const fieldText = [page.source, ...page.fields.body].filter(nonEmpty).join('\n');
    return {
      title: page.title,
      contextText: [page.aliases.join(', '), page.summary, page.whenToUse, ...page.fields.context].filter(nonEmpty).join('\n'),
      sections: fieldText === '' ? sections : [...sections, { headingPath: '', text: fieldText }],
    };
  },
};

async function loadAttachment(tx: ReadTx, entityId: string): Promise<{ title: string; text: string } | null> {
  const row = await dbOf(tx)
    .selectFrom('kb_attachments as a')
    .innerJoin('entities as e', (join) => join.onRef('e.id', '=', 'a.entity_id').onRef('e.owner_id', '=', 'a.owner_id'))
    .select(['e.title', 'a.extracted_text'])
    .where('a.entity_id', '=', entityId)
    .executeTakeFirst();
  return row === undefined ? null : { title: row.title, text: row.extracted_text ?? '' };
}

export const attachmentSearchProvider: SearchProvider = {
  async toSearchDocument(entityId, tx) {
    const attachment = await loadAttachment(tx, entityId);
    if (attachment === null) return null;
    return { title: attachment.title, aliases: [], contextText: '', bodyText: attachment.text, summary: null, noteTypeId: null };
  },

  async toChunkSource(entityId, tx) {
    const attachment = await loadAttachment(tx, entityId);
    if (attachment === null) return null;
    return { title: attachment.title, contextText: '', sections: [{ headingPath: '', text: attachment.text }] };
  },
};
