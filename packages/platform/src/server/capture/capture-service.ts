import { ownerOf, sqlFor } from '@archlin/db/scoped';
import { ConflictError, NotFoundError, UnsupportedMediaTypeError, ValidationError } from '@archlin/kernel';
import type { Clock, Ids, Logger, OwnerScope, OwnerUnitOfWork, ReadTx, WriteTx } from '@archlin/kernel';
import type { Selectable } from 'kysely';
import { z } from 'zod';
import { CAPTURE_MAX_FILES, CAPTURE_TEXT_MAX_CHARS, captureUrlSchema, sourceLabelSchema } from '../../contracts';
import type { CaptureReceipt, CaptureSourceAdapter, InboxItemView, ParsedCapture, UpdateSourceInput } from '../../contracts';
import { normalizeFilename, sniffMime } from '../files';
import type { BlobService, StagedFile } from '../files';
import { isAcceptedCaptureMime } from './accepted-mime';
import { captureFingerprint } from './fingerprint';
import type { CaptureDatabase, InboxItemsTable } from './schema';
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
  clock: Clock;
  ids: Ids;
  logger: Logger;
}

export interface CaptureService {
  capture(scope: OwnerScope, input: CaptureInput): Promise<CaptureReceipt>;
  updateSource(tx: WriteTx, input: UpdateSourceInput): Promise<InboxItemView>;
  item(tx: ReadTx, inboxItemId: string): Promise<InboxItemView>;
  file(tx: ReadTx, fileId: string): Promise<InboxFileRecord>;
}

type ItemRow = Selectable<InboxItemsTable>;

const parsedCaptureSchema: z.ZodType<ParsedCapture> = z.union([
  z.strictObject({ format: z.literal('plain') }),
  z.strictObject({
    format: z.literal('whatsapp'),
    messages: z.array(z.strictObject({ sender: z.string(), sentAt: z.string().nullable(), text: z.string() })),
  }),
]);

const itemNotFound = () => new NotFoundError('inbox_item_not_found', 'Item Inbox tidak ditemukan');
const fileNotFound = () => new NotFoundError('inbox_file_not_found', 'File Inbox tidak ditemukan');
const itemTriaged = (resultEntityId: string | null) =>
  new ConflictError('inbox_item_triaged', 'Item ini sudah dirapikan', { resultEntityId });

function dbOf(tx: ReadTx) {
  return sqlFor<CaptureDatabase>(tx);
}

// Postgres rejects NUL in text and an unpaired surrogate in jsonb, and a JSON body can carry both.
const storable = (value: string): string => value.replaceAll('\u0000', '').replace(/\p{Surrogate}/gu, '�');

// A code point is at most two UTF-16 units, so only the band in between needs counting.
const exceedsCodePoints = (text: string, max: number): boolean =>
  text.length > max && (text.length > max * 2 || [...text].length > max);

function cleanLabel(raw: string | null): string | null {
  if (raw === null) return null;
  const label = storable(raw).trim();
  if (label === '') return null;
  if (!sourceLabelSchema.safeParse(label).success) {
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
  if (text.trim() === '' && url === null && files.length === 0) {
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

export function createCaptureService(deps: CaptureServiceDeps): CaptureService {
  const { uow, blobs, clock, ids, logger } = deps;

  function parsedOf(row: ItemRow): ParsedCapture {
    const parsed = parsedCaptureSchema.safeParse(row.parsed);
    if (parsed.success) return parsed.data;
    logger.warn({ inboxItemId: row.id }, 'stored capture parse is invalid');
    return { format: 'plain' };
  }

  async function viewsOf(tx: ReadTx, rows: readonly ItemRow[]): Promise<InboxItemView[]> {
    if (rows.length === 0) return [];
    const files = await dbOf(tx)
      .selectFrom('inbox_item_files')
      .select(['id', 'inbox_item_id', 'filename', 'mime', 'size'])
      .where(
        'inbox_item_id',
        'in',
        rows.map((row) => row.id),
      )
      .orderBy('position')
      .execute();
    return rows.map((row) => ({
      id: row.id,
      sourceAdapter: row.source_adapter,
      sourceLabel: row.source_label,
      rawText: row.raw_text,
      url: row.url,
      parsed: parsedOf(row),
      status: row.status,
      snoozedUntil: row.snoozed_until?.toISOString() ?? null,
      createdAt: row.created_at.toISOString(),
      discardedAt: row.discarded_at?.toISOString() ?? null,
      triagedAt: row.triaged_at?.toISOString() ?? null,
      resultEntityId: row.result_entity_id,
      files: files
        .filter((file) => file.inbox_item_id === row.id)
        .map((file) => ({ id: file.id, filename: file.filename, mime: file.mime, size: Number(file.size) })),
    }));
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
      await dbOf(tx).updateTable('inbox_items').set({ source_label: sourceLabel }).where('id', '=', row.id).execute();
      return item(tx, row.id);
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
