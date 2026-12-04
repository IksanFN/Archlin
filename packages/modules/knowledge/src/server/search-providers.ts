import { sqlFor } from '@archlin/db/scoped';
import type { ReadTx, SearchDocument, SearchProvider } from '@archlin/kernel';
import type { EntitiesDatabase } from '@archlin/platform/server';
import { isEmptyValue, parseFieldSchema } from '../shared/field-schema';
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
  noteTypeId: string;
  fields: { context: string[]; body: string[] };
}

// The stored document is selected only for chunking; the keyword document reads the flattened text instead.
function pageQuery(tx: ReadTx, entityId: string) {
  return dbOf(tx)
    .selectFrom('kb_pages as p')
    .innerJoin('entities as e', (join) => join.onRef('e.id', '=', 'p.entity_id').onRef('e.owner_id', '=', 'p.owner_id'))
    .innerJoin('kb_note_types as t', (join) => join.onRef('t.id', '=', 'p.note_type_id').onRef('t.owner_id', '=', 'p.owner_id'))
    .select(['e.title', 'p.aliases', 'p.summary', 'p.when_to_use', 'p.source', 'p.properties', 'p.note_type_id', 't.field_schema'])
    .where('p.entity_id', '=', entityId);
}

function pageParts(row: {
  title: string;
  aliases: string[];
  summary: string | null;
  when_to_use: string | null;
  source: string | null;
  properties: unknown;
  note_type_id: string;
  field_schema: unknown;
}): PageParts {
  return {
    title: row.title,
    aliases: row.aliases,
    summary: row.summary,
    whenToUse: row.when_to_use,
    source: row.source,
    noteTypeId: row.note_type_id,
    fields: pageSearchFields({ properties: asRecord(row.properties), fieldSchema: parseFieldSchema(row.field_schema) }),
  };
}

export const pageSearchProvider: SearchProvider = {
  async toSearchDocument(entityId, tx): Promise<SearchDocument | null> {
    const row = await pageQuery(tx, entityId).select('p.content_text').executeTakeFirst();
    if (row === undefined) return null;
    const page = pageParts(row);
    return {
      title: page.title,
      aliases: page.aliases,
      contextText: [page.summary, page.whenToUse, ...page.fields.context].filter(nonEmpty).join('\n'),
      bodyText: [row.content_text, page.source, ...page.fields.body].filter(nonEmpty).join('\n'),
      summary: page.summary,
      noteTypeId: page.noteTypeId,
    };
  },

  async toChunkSource(entityId, tx) {
    const row = await pageQuery(tx, entityId).select('p.content').executeTakeFirst();
    if (row === undefined) return null;
    const page = pageParts(row);
    const sections = documentSections(parseDocument(row.content));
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
