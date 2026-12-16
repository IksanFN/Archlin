import { ownerOf, sqlFor } from '@archlin/db/scoped';
import { ConflictError, NotFoundError, UnsupportedMediaTypeError, ValidationError } from '@archlin/kernel';
import type {
  CaptureFile,
  CaptureTarget,
  CaptureTargetRegistry,
  Clock,
  Ids,
  KindLookup,
  Logger,
  OwnerScope,
  OwnerUnitOfWork,
  ReadTx,
  WriteTx,
} from '@archlin/kernel';
import { sql } from 'kysely';
import type { RawBuilder, Selectable, Updateable } from 'kysely';
import { z } from 'zod';
import {
  CAPTURE_MAX_FILES,
  CAPTURE_TEXT_MAX_CHARS,
  captureUrlSchema,
  exceedsCodePoints,
  firstCodePoints,
  INBOX_AGING_DAYS,
  INBOX_PREVIEW_CHARS,
  SOURCE_LABEL_MAX_CHARS,
  SOURCE_LABEL_SUGGESTIONS,
  SUGGESTION_LIMIT,
  SUGGESTION_TEXT_CHARS,
  visibleText,
} from '../../contracts';
import type {
  CaptureReceipt,
  CaptureSourceAdapter,
  CaptureSuggestions,
  InboxBadge,
  InboxFileView,
  InboxItemIdInput,
  InboxItemSummary,
  InboxItemView,
  InboxListInput,
  InboxPage,
  InboxTab,
  ParsedCapture,
  SnoozeInput,
  TriageInput,
  TriageResult,
  UpdateSourceInput,
} from '../../contracts';
import { normalizeFilename, sniffMime } from '../files';
import type { BlobService, StagedFile } from '../files';
import { DEFAULT_TIMEZONE } from '../search/filters';
import type { SearchService } from '../search/search-service';
import { isAcceptedCaptureMime } from './accepted-mime';
import { captureFingerprint } from './fingerprint';
import type { CaptureDatabase, InboxItemsTable } from './schema';
import type { CaptureSettings } from './settings';
import { SNOOZE_LOCAL_TIME, snoozeDate } from './snooze';
import { parseSource } from './source-parser';

export interface IncomingFile {
  readonly filename: string;
  readonly declaredMime: string | null;
  readonly staged: StagedFile;
}

export interface CaptureInput {
  sourceAdapter: CaptureSourceAdapter;
  clientCaptureId: string;
  text: string;
  url: string | null;
  sourceLabel: string | null;
  files: readonly IncomingFile[];
  // A resend answers with the stored item; set when this label is the sender's choice and should replace the stored one.
  relabelOnResend?: boolean;
}

export interface InboxFileRecord {
  id: string;
  blobSha256: string;
  filename: string;
  mime: string;
  size: number;
}

export interface CaptureServiceDeps {
  uow: OwnerUnitOfWork;
  blobs: BlobService;
  targets: CaptureTargetRegistry;
  registry: KindLookup;
  search: Pick<SearchService, 'related'>;
  settings: CaptureSettings;
  clock: Clock;
  ids: Ids;
  logger: Logger;
}

export interface CaptureService {
  capture(scope: OwnerScope, input: CaptureInput): Promise<CaptureReceipt>;
  updateSource(tx: WriteTx, input: UpdateSourceInput): Promise<InboxItemView>;
  item(tx: ReadTx, inboxItemId: string): Promise<InboxItemView>;
  file(tx: ReadTx, fileId: string): Promise<InboxFileRecord>;
  list(tx: ReadTx, input: InboxListInput): Promise<InboxPage>;
  badge(tx: ReadTx): Promise<InboxBadge>;
  sourceLabels(tx: ReadTx): Promise<string[]>;
  snooze(tx: WriteTx, input: SnoozeInput): Promise<InboxItemView>;
  discard(tx: WriteTx, input: InboxItemIdInput): Promise<InboxItemView>;
  restore(tx: WriteTx, input: InboxItemIdInput): Promise<InboxItemView>;
  // Its own transaction, so the outcome is logged only once it has committed.
  triage(scope: OwnerScope, input: TriageInput): Promise<TriageResult>;
  suggestions(scope: OwnerScope, input: InboxItemIdInput): Promise<CaptureSuggestions>;
}

type ItemRow = Selectable<InboxItemsTable>;

const SUMMARY_COLUMNS = [
  'id',
  'source_adapter',
  'source_label',
  'url',
  'status',
  'snoozed_until',
  'created_at',
  'discarded_at',
  'triaged_at',
  'result_entity_id',
] as const;
type SummaryRow = Pick<ItemRow, (typeof SUMMARY_COLUMNS)[number]>;

const parsedCaptureSchema: z.ZodType<ParsedCapture> = z.union([
  z.strictObject({ format: z.literal('plain') }),
  z.strictObject({
    format: z.literal('whatsapp'),
    messages: z.array(z.strictObject({ sender: z.string(), sentAt: z.string().nullable(), text: z.string() })),
  }),
]);

const PLAIN_CAPTURE: ParsedCapture = { format: 'plain' };

// The date, time and sender in front of every copied chat line say nothing about its subject.
function spokenText(rawText: string, parsed: ParsedCapture): string {
  return parsed.format === 'whatsapp' ? parsed.messages.map((message) => message.text).join('\n') : rawText;
}

const itemNotFound = () => new NotFoundError('inbox_item_not_found', 'Item Inbox tidak ditemukan');
const fileNotFound = () => new NotFoundError('inbox_file_not_found', 'File Inbox tidak ditemukan');
const itemTriaged = (resultEntityId: string | null) =>
  new ConflictError('inbox_item_triaged', 'Item ini sudah dirapikan', { resultEntityId });
const itemDiscarded = () => new ConflictError('inbox_item_discarded', 'Item ini sudah dibuang');
const itemNotDiscarded = () => new ConflictError('inbox_item_not_discarded', 'Item ini tidak ada di Dibuang');

function dbOf(tx: ReadTx) {
  return sqlFor<CaptureDatabase>(tx);
}

// A snoozed item joins Baru the moment it falls due, without anything writing to it.
export const dueAt = (now: Date): RawBuilder<boolean> =>
  sql<boolean>`(status = 'new' or (status = 'snoozed' and snoozed_until <= ${now}))`;
const snoozedAt = (now: Date): RawBuilder<boolean> => sql<boolean>`(status = 'snoozed' and snoozed_until > ${now})`;

// One count per tab, each matching that tab's partial index, so triaged rows (never deleted) are never read.
// Exported so the integration test runs EXPLAIN on the exact SQL list() executes.
export function inboxCountsSql(now: Date): RawBuilder<{ due: number; snoozed: number; discarded: number }> {
  return sql<{ due: number; snoozed: number; discarded: number }>`
    select (select count(*)::int from public.inbox_items where ${dueAt(now)}) as due,
           (select count(*)::int from public.inbox_items where ${snoozedAt(now)}) as snoozed,
           (select count(*)::int from public.inbox_items where status = 'discarded') as discarded`;
}

async function ownerTimeZone(tx: ReadTx): Promise<string> {
  const { rows } = await sql<{ timezone: string }>`
    select timezone from public.user_settings where owner_id = ${ownerOf(tx)}::uuid`.execute(dbOf(tx));
  return rows[0]?.timezone ?? DEFAULT_TIMEZONE;
}

// The owner's wall clock is applied by the database, which knows the zone rules; this side only does calendar days.
async function wakeTime(tx: ReadTx, now: Date, input: SnoozeInput): Promise<Date> {
  const timeZone = await ownerTimeZone(tx);
  const today = await sql<{ day: string }>`
    select (${now}::timestamptz at time zone ${timeZone})::date::text as day`.execute(dbOf(tx));
  const date = snoozeDate(today.rows[0]?.day ?? '', 'date' in input ? { date: input.date } : { preset: input.preset });
  const wake = await sql<{ at: Date }>`
    select ((${date}::date + ${SNOOZE_LOCAL_TIME}::time) at time zone ${timeZone}) as at`.execute(dbOf(tx));
  const at = wake.rows[0]?.at;
  if (!at) throw new Error('The database returned no wake time');
  return at;
}

// Postgres rejects NUL in text and an unpaired surrogate in jsonb, and a JSON body can carry both.
const storable = (value: string): string => value.replaceAll('\u0000', '').replace(/\p{Surrogate}/gu, '�');

function cleanLabel(raw: string | null): string | null {
  if (raw === null) return null;
  const label = visibleText(storable(raw));
  if (label === '') return null;
  if (exceedsCodePoints(label, SOURCE_LABEL_MAX_CHARS)) {
    throw new ValidationError('source_label_too_long', 'Label sumber terlalu panjang');
  }
  return label;
}

function cleanUrl(raw: string | null): string | null {
  if (raw === null) return null;
  const parsed = captureUrlSchema.safeParse(storable(raw));
  if (!parsed.success) throw new ValidationError('invalid_url', 'URL tidak valid');
  return parsed.data;
}

async function acceptFile(file: IncomingFile) {
  if (file.staged.size === 0) throw new ValidationError('file_empty', 'File kosong');
  const mime = await sniffMime({ head: file.staged.head, declaredMime: file.declaredMime });
  if (!isAcceptedCaptureMime(mime)) throw new UnsupportedMediaTypeError();
  return { staged: file.staged, filename: normalizeFilename(file.filename), mime };
}

// Every rule is checked before a transaction opens, so a refused capture leaves nothing behind.
async function prepare(input: CaptureInput) {
  const text = storable(input.text);
  if (exceedsCodePoints(text, CAPTURE_TEXT_MAX_CHARS)) {
    throw new ValidationError('capture_text_too_long', 'Teks terlalu panjang');
  }
  const url = cleanUrl(input.url);
  const sourceLabel = cleanLabel(input.sourceLabel);
  if (input.files.length > CAPTURE_MAX_FILES) throw new ValidationError('too_many_files', 'Terlalu banyak file');
  const files = [];
  for (const file of input.files) files.push(await acceptFile(file));
  if (visibleText(text) === '' && url === null && files.length === 0) {
    throw new ValidationError('capture_empty', 'Tidak ada yang bisa disimpan');
  }
  const requestHash = captureFingerprint({
    sourceAdapter: input.sourceAdapter,
    text,
    url,
    files: files.map((file) => ({ sha256: file.staged.sha256, filename: file.filename })),
  });
  return { text, url, sourceLabel, files, requestHash };
}

function parseTargetInput(target: CaptureTarget, input: unknown): unknown {
  try {
    return target.inputSchema.parse(input);
  } catch (err) {
    if (!(err instanceof z.ZodError)) throw err;
    throw new ValidationError('invalid_capture_input', 'Isian triage tidak valid', {
      issues: err.issues.map((issue) => ({ path: issue.path.join('.'), message: issue.message })),
    });
  }
}

async function filesOf(tx: ReadTx, inboxItemId: string): Promise<CaptureFile[]> {
  const rows = await dbOf(tx)
    .selectFrom('inbox_item_files')
    .select(['id', 'blob_sha256', 'filename', 'mime', 'size'])
    .where('inbox_item_id', '=', inboxItemId)
    .orderBy('position')
    .execute();
  return rows.map((row) => ({
    id: row.id,
    blobSha256: row.blob_sha256,
    filename: row.filename,
    mime: row.mime,
    size: Number(row.size),
  }));
}

async function createdEntity(tx: ReadTx, entityId: string): Promise<TriageResult> {
  const { rows } = await sql<{ kind: string; title: string; slug: string }>`
    select e.kind, e.title, s.slug
    from public.entities e
    inner join public.spaces s on s.owner_id = e.owner_id and s.id = e.space_id
    where e.id = ${entityId}`.execute(dbOf(tx));
  const row = rows[0];
  if (!row) throw new Error('The capture target returned an entity that does not exist');
  return { entityId, kind: row.kind, spaceSlug: row.slug, title: row.title };
}

export function createCaptureService(deps: CaptureServiceDeps): CaptureService {
  const { uow, blobs, targets, registry, search, settings, clock, ids, logger } = deps;

  function parsedOf(row: ItemRow): ParsedCapture {
    const parsed = parsedCaptureSchema.safeParse(row.parsed);
    if (parsed.success) return parsed.data;
    logger.warn({ inboxItemId: row.id }, 'stored capture parse is invalid');
    return { format: 'plain' };
  }

  async function filesByItem(tx: ReadTx, inboxItemIds: readonly string[]): Promise<Map<string, InboxFileView[]>> {
    const byItem = new Map<string, InboxFileView[]>(inboxItemIds.map((id) => [id, []]));
    if (inboxItemIds.length === 0) return byItem;
    const rows = await dbOf(tx)
      .selectFrom('inbox_item_files')
      .select(['id', 'inbox_item_id', 'filename', 'mime', 'size'])
      .where('inbox_item_id', 'in', [...inboxItemIds])
      .orderBy('position')
      .execute();
    for (const row of rows) {
      byItem.get(row.inbox_item_id)?.push({ id: row.id, filename: row.filename, mime: row.mime, size: Number(row.size) });
    }
    return byItem;
  }

  function stateOf(row: SummaryRow, files: Map<string, InboxFileView[]>) {
    return {
      id: row.id,
      sourceAdapter: row.source_adapter,
      sourceLabel: row.source_label,
      url: row.url,
      status: row.status,
      snoozedUntil: row.snoozed_until?.toISOString() ?? null,
      createdAt: row.created_at.toISOString(),
      discardedAt: row.discarded_at?.toISOString() ?? null,
      triagedAt: row.triaged_at?.toISOString() ?? null,
      resultEntityId: row.result_entity_id,
      files: files.get(row.id) ?? [],
    };
  }

  async function summariesOf(
    tx: ReadTx,
    rows: readonly (SummaryRow & { preview: string; truncated: boolean })[],
  ): Promise<InboxItemSummary[]> {
    const files = await filesByItem(tx, rows.map((row) => row.id));
    // Parsing the 280-character head costs less than reading each row's stored parse.
    return rows.map((row) => ({
      ...stateOf(row, files),
      preview: spokenText(row.preview, parseSource(row.preview)),
      truncated: row.truncated,
    }));
  }

  async function viewsOf(tx: ReadTx, rows: readonly ItemRow[]): Promise<InboxItemView[]> {
    const files = await filesByItem(tx, rows.map((row) => row.id));
    return rows.map((row) => ({ ...stateOf(row, files), rawText: row.raw_text, parsed: parsedOf(row) }));
  }

  async function item(tx: ReadTx, inboxItemId: string): Promise<InboxItemView> {
    const row = await dbOf(tx).selectFrom('inbox_items').selectAll().where('id', '=', inboxItemId).executeTakeFirst();
    const [view] = await viewsOf(tx, row ? [row] : []);
    if (!view) throw itemNotFound();
    return view;
  }

  // Every status change reads the item under this row lock, so two tabs cannot act on the same state.
  async function lockItem(tx: WriteTx, inboxItemId: string): Promise<ItemRow> {
    const row = await dbOf(tx)
      .selectFrom('inbox_items')
      .selectAll()
      .where('id', '=', inboxItemId)
      .forUpdate()
      .executeTakeFirst();
    if (!row) throw itemNotFound();
    return row;
  }

  // A triaged item's note already took its label, so a late resend leaves it alone.
  async function relabelUntriaged(tx: WriteTx, inboxItemId: string, sourceLabel: string | null): Promise<void> {
    const row = await lockItem(tx, inboxItemId);
    if (row.status !== 'triaged') await update(tx, row.id, { source_label: sourceLabel });
  }

  async function update(tx: WriteTx, inboxItemId: string, patch: Updateable<InboxItemsTable>): Promise<InboxItemView> {
    await dbOf(tx).updateTable('inbox_items').set(patch).where('id', '=', inboxItemId).execute();
    return item(tx, inboxItemId);
  }

  async function triageIn(tx: WriteTx, input: TriageInput): Promise<{ result: TriageResult; files: number }> {
    const row = await lockItem(tx, input.inboxItemId);
    if (row.status === 'triaged') throw itemTriaged(row.result_entity_id);
    if (row.status === 'discarded') throw itemDiscarded();
    const target = targets.get(input.targetId);
    if (!target) throw new ValidationError('unknown_capture_target', 'Tujuan triage tidak dikenali');
    const parsed = parseTargetInput(target, input.input);
    const files = await filesOf(tx, row.id);
    // The target takes the tree lock, and the blob lock always comes before it.
    if (files.length > 0) await blobs.lock(tx);
    const { entityId } = await target.commit(
      {
        id: row.id,
        sourceLabel: row.source_label,
        rawText: row.raw_text,
        url: row.url,
        createdAt: row.created_at,
        timeZone: await ownerTimeZone(tx),
        files,
      },
      parsed,
      tx,
    );
    const db = dbOf(tx);
    await db
      .updateTable('inbox_items')
      .set({
        status: 'triaged',
        result_entity_id: entityId,
        triaged_at: clock.now(),
        snoozed_until: null,
        // The note holds the content now; the retry keys stay, and the label stays for the source suggestions.
        raw_text: '',
        url: null,
        parsed: JSON.stringify(PLAIN_CAPTURE),
      })
      .where('id', '=', row.id)
      .execute();
    // The target holds its own references to the blobs now; the inbox rows would keep them alive twice.
    await db.deleteFrom('inbox_item_files').where('inbox_item_id', '=', row.id).execute();
    return { result: await createdEntity(tx, entityId), files: files.length };
  }

  async function listPage(tx: ReadTx, tab: InboxTab, offset: number, limit: number, now: Date) {
    const all = dbOf(tx)
      .selectFrom('inbox_items')
      .select([
        ...SUMMARY_COLUMNS,
        sql<string>`left(raw_text, ${INBOX_PREVIEW_CHARS})`.as('preview'),
        sql<boolean>`char_length(raw_text) > ${INBOX_PREVIEW_CHARS}`.as('truncated'),
      ]);
    const ordered =
      tab === 'new'
        ? all.where(dueAt(now)).orderBy('created_at').orderBy('id')
        : tab === 'snoozed'
          ? all.where(snoozedAt(now)).orderBy('snoozed_until').orderBy('id')
          : all.where('status', '=', 'discarded').orderBy('discarded_at', 'desc').orderBy('id', 'desc');
    // One row past the page tells whether there is a next one.
    return ordered
      .limit(limit + 1)
      .offset(offset)
      .execute();
  }

  return {
    async capture(scope, input) {
      const draft = await prepare(input);
      const receipt = await uow.write(scope, async (tx) => {
        // Retries of one capture queue here, so the later one reads the first row instead of hitting the unique key.
        await blobs.lock(tx);
        const db = dbOf(tx);
        const known = await db
          .selectFrom('inbox_items')
          .select(['id', 'request_hash'])
          .where('client_capture_id', '=', input.clientCaptureId)
          .executeTakeFirst();
        if (known) {
          if (known.request_hash !== draft.requestHash) {
            throw new ConflictError('capture_conflict', 'Kunci ini sudah dipakai untuk isi yang berbeda');
          }
          return { inboxItemId: known.id, created: false };
        }

        for (const file of draft.files) await blobs.register(tx, file.staged);
        const inboxItemId = ids.uuidv7();
        await db
          .insertInto('inbox_items')
          .values({
            id: inboxItemId,
            owner_id: ownerOf(tx),
            source_adapter: input.sourceAdapter,
            source_label: draft.sourceLabel,
            raw_text: draft.text,
            url: draft.url,
            parsed: JSON.stringify(parseSource(draft.text)),
            status: 'new',
            snoozed_until: null,
            result_entity_id: null,
            client_capture_id: input.clientCaptureId,
            request_hash: draft.requestHash,
            created_at: clock.now(),
            triaged_at: null,
            discarded_at: null,
          })
          .execute();
        if (draft.files.length > 0) {
          await db
            .insertInto('inbox_item_files')
            .values(
              draft.files.map((file, position) => ({
                id: ids.uuidv7(),
                owner_id: ownerOf(tx),
                inbox_item_id: inboxItemId,
                position,
                blob_sha256: file.staged.sha256,
                filename: file.filename,
                mime: file.mime,
                size: file.staged.size,
              })),
            )
            .execute();
        }
        return { inboxItemId, created: true };
      });
      // Its own transaction: inside the first, this row lock would follow the blob lock, the reverse of triage's order.
      if (!receipt.created && input.relabelOnResend === true) {
        await uow.write(scope, (tx) => relabelUntriaged(tx, receipt.inboxItemId, draft.sourceLabel));
      }
      // Text, label, url and filenames are what the owner keeps, so only shape and outcome are logged (spec 13.4 K7).
      logger.info(
        { adapter: input.sourceAdapter, textLength: draft.text.length, files: draft.files.length, created: receipt.created },
        'capture stored',
      );
      return receipt;
    },

    async updateSource(tx, input) {
      const sourceLabel = cleanLabel(input.sourceLabel);
      const row = await lockItem(tx, input.inboxItemId);
      if (row.status === 'triaged') throw itemTriaged(row.result_entity_id);
      return update(tx, row.id, { source_label: sourceLabel });
    },

    async list(tx, input) {
      const now = clock.now();
      const rows = await listPage(tx, input.tab, input.offset, input.limit, now);
      const counted = await inboxCountsSql(now).execute(dbOf(tx));
      const counts = counted.rows[0];
      return {
        tab: input.tab,
        items: await summariesOf(tx, rows.slice(0, input.limit)),
        counts: { new: counts?.due ?? 0, snoozed: counts?.snoozed ?? 0, discarded: counts?.discarded ?? 0 },
        hasMore: rows.length > input.limit,
      };
    },

    async badge(tx) {
      const now = clock.now();
      const agedBefore = new Date(now.getTime() - INBOX_AGING_DAYS * 86_400_000);
      const counted = await sql<{ count: number; aging: boolean }>`
        select count(*)::int as count, coalesce(bool_or(created_at < ${agedBefore}), false) as aging
        from public.inbox_items
        where ${dueAt(now)}`.execute(dbOf(tx));
      return { count: counted.rows[0]?.count ?? 0, aging: counted.rows[0]?.aging ?? false };
    },

    async sourceLabels(tx) {
      const rows = await dbOf(tx)
        .selectFrom('inbox_items')
        .select('source_label')
        .where('source_label', 'is not', null)
        .groupBy('source_label')
        .orderBy(sql`max(created_at)`, 'desc')
        .orderBy('source_label')
        .limit(SOURCE_LABEL_SUGGESTIONS)
        .execute();
      return rows.flatMap((row) => (row.source_label === null ? [] : [row.source_label]));
    },

    async snooze(tx, input) {
      const row = await lockItem(tx, input.inboxItemId);
      if (row.status === 'triaged') throw itemTriaged(row.result_entity_id);
      if (row.status === 'discarded') throw itemDiscarded();
      return update(tx, row.id, { status: 'snoozed', snoozed_until: await wakeTime(tx, clock.now(), input) });
    },

    async discard(tx, input) {
      const row = await lockItem(tx, input.inboxItemId);
      if (row.status === 'triaged') throw itemTriaged(row.result_entity_id);
      // Discarding again keeps the first time, so a repeated click cannot postpone the purge.
      if (row.status === 'discarded') return item(tx, row.id);
      return update(tx, row.id, { status: 'discarded', discarded_at: clock.now(), snoozed_until: null });
    },

    async restore(tx, input) {
      const row = await lockItem(tx, input.inboxItemId);
      if (row.status === 'new') return item(tx, row.id);
      if (row.status !== 'discarded') throw itemNotDiscarded();
      return update(tx, row.id, { status: 'new', discarded_at: null });
    },

    async triage(scope, input) {
      const { result, files } = await uow.write(scope, (tx) => triageIn(tx, input));
      logger.info({ targetId: input.targetId, files, outcome: 'triaged' }, 'capture triaged');
      return result;
    },

    async suggestions(scope, input) {
      const { rawText, url, parsed } = await uow.read(scope, (tx) => item(tx, input.inboxItemId));
      const body = spokenText(rawText, parsed);
      const text = visibleText(body) === '' ? (url ?? '') : firstCodePoints(body, SUGGESTION_TEXT_CHARS);
      if (text.trim() === '') return { related: [], possibleDuplicate: null, degraded: [] };
      const kinds = registry.searchableKinds.filter((kind) => registry.treeableKinds.includes(kind));
      const { items, degraded } = await search.related(scope, { text, kinds, limit: SUGGESTION_LIMIT });
      const [top] = items;
      const { semantic, trigram } = settings.duplicateThresholds;
      const duplicated =
        top !== undefined &&
        ((top.semantic !== null && top.semantic >= semantic) || (top.trigram !== null && top.trigram >= trigram));
      return { related: items.map((entry) => entry.hit), possibleDuplicate: duplicated ? top.hit : null, degraded };
    },

    item,

    async file(tx, fileId) {
      const row = await dbOf(tx)
        .selectFrom('inbox_item_files')
        .select(['id', 'blob_sha256', 'filename', 'mime', 'size'])
        .where('id', '=', fileId)
        .executeTakeFirst();
      if (!row) throw fileNotFound();
      return { id: row.id, blobSha256: row.blob_sha256, filename: row.filename, mime: row.mime, size: Number(row.size) };
    },
  };
}
