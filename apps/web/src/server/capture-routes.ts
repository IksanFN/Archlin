import { ConflictError, systemIds, UnsupportedMediaTypeError, ValidationError } from '@archlin/kernel';
import type { Ids, Logger, OwnerScope, OwnerUnitOfWork } from '@archlin/kernel';
import { apiCaptureJsonSchema, blobKey, CAPTURE_BODY_MAX_BYTES, captureUrlSchema } from '@archlin/platform/contracts';
import type { CaptureReceipt, CaptureSourceAdapter } from '@archlin/platform/contracts';
import { FileMissingError } from '@archlin/platform/server';
import type { AuthContext, CaptureService, FileStorage, IncomingFile } from '@archlin/platform/server';
import { z } from 'zod';
import { getContainer } from './container';
import { AppError } from './errors';
import { asAppError, contentDisposition } from './file-routes';
import { readMultipart } from './multipart';
import { createFixedWindowLimiter, spendOrRefuse } from './rate-limiter';
import type { FixedWindowLimiter } from './rate-limiter';
import { readJsonBody } from './route-wrappers';

export interface CaptureRouteDeps {
  uow: OwnerUnitOfWork;
  capture: CaptureService;
  files: FileStorage;
  ids: Ids;
  logger: Logger;
  shareLimiter: FixedWindowLimiter;
}

// Bounds what a post that slips past the worker's referrer check can store; a queue flush that hits it retries later.
const SHARES_PER_MINUTE = 30;
let shareLimiter: FixedWindowLimiter | undefined;

export function captureRouteDeps(): CaptureRouteDeps {
  const { uow, capture, files, logger, clock } = getContainer();
  shareLimiter ??= createFixedWindowLimiter({ limit: SHARES_PER_MINUTE, windowMs: 60_000, clock });
  return { uow, capture, files, ids: systemIds, logger, shareLimiter };
}

interface ShareRouteArgs {
  request: Request;
  auth: AuthContext;
}

interface ApiRouteArgs {
  request: Request;
  owner: OwnerScope;
  tokenId: string;
}

const API_CAPTURE_FIELDS = ['text', 'url', 'sourceLabel', 'clientCaptureId'] as const;

const INBOX_FILE_PATH = /^\/files\/inbox\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/;
const inboxFileNotFound = () => new AppError({ code: 'inbox_file_not_found', message: 'File Inbox tidak ditemukan', status: 404 });

// Share sheets spread title, text and url inconsistently across browsers, so fold non-web URLs and unseen titles into text.
export function normalizeSharePayload(fields: { title: string; text: string; url: string }): { text: string; url: string | null } {
  const title = fields.title.trim();
  const rawUrl = fields.url.trim();
  let text = fields.text.trim();
  if (title !== '' && !text.includes(title)) {
    text = text === '' ? title : `${title}\n${text}`;
  }
  if (rawUrl === '') return { text, url: null };
  const parsedUrl = captureUrlSchema.safeParse(rawUrl);
  if (parsedUrl.success) return { text, url: parsedUrl.data };
  if (!text.includes(rawUrl)) {
    text = text === '' ? rawUrl : `${text}\n${rawUrl}`;
  }
  return { text, url: null };
}

export async function stageCaptureFiles(files: readonly File[], storage: FileStorage): Promise<IncomingFile[]> {
  const incoming: IncomingFile[] = [];
  try {
    for (const file of files) {
      const staged = await storage.stage(file.stream() as ReadableStream<Uint8Array>, { maxBytes: CAPTURE_BODY_MAX_BYTES });
      incoming.push({
        filename: file.name,
        declaredMime: file.type || null,
        staged,
      });
    }
    return incoming;
  } catch (err) {
    for (const file of incoming) await storage.discard(file.staged);
    throw asAppError(err);
  }
}

async function storeCapture(
  scope: OwnerScope,
  draft: {
    sourceAdapter: CaptureSourceAdapter;
    clientCaptureId: string;
    text: string;
    url: string | null;
    sourceLabel: string | null;
  },
  files: readonly File[],
  deps: CaptureRouteDeps,
): Promise<CaptureReceipt> {
  let incoming: IncomingFile[] = [];
  try {
    incoming = await stageCaptureFiles(files, deps.files);
    return await deps.capture.capture(scope, { ...draft, files: incoming });
  } catch (err) {
    throw asAppError(err);
  } finally {
    for (const file of incoming) await deps.files.discard(file.staged);
  }
}

async function relabel(scope: OwnerScope, inboxItemId: string, sourceLabel: string | null, deps: CaptureRouteDeps): Promise<void> {
  try {
    await deps.uow.write(scope, (tx) => deps.capture.updateSource(tx, { inboxItemId, sourceLabel }));
  } catch (err) {
    // A triaged item lives in its note now; refusing the resend would only strand the share on the device.
    if (!(err instanceof ConflictError) || err.code !== 'inbox_item_triaged') throw err;
  }
}

export async function handleShareCapture({ request, auth }: ShareRouteArgs, deps: CaptureRouteDeps): Promise<Response> {
  spendOrRefuse(deps.shareLimiter, auth.sessionPublicId);
  const { fields, files } = await readMultipart(request, CAPTURE_BODY_MAX_BYTES, 'files');
  const clientIdParsed = z.uuid().safeParse(fields.get('clientCaptureId'));
  if (!clientIdParsed.success) {
    throw new ValidationError('invalid_input', 'Input tidak valid');
  }
  const normalized = normalizeSharePayload({
    title: fields.get('title') ?? '',
    text: fields.get('text') ?? '',
    url: fields.get('url') ?? '',
  });
  const sourceLabel = fields.get('sourceLabel') ?? null;

  const receipt = await storeCapture(
    auth.scope,
    {
      sourceAdapter: 'share',
      clientCaptureId: clientIdParsed.data,
      text: normalized.text,
      url: normalized.url,
      sourceLabel,
    },
    files,
    deps,
  );
  // A resend answers with the first item, which never saw a label typed while the share waited on the device.
  if (!receipt.created && fields.get('sourceEdited') === '1') await relabel(auth.scope, receipt.inboxItemId, sourceLabel, deps);
  // Share payloads hold personal content, so only counts and outcome reach the log (K7).
  deps.logger.info({ files: files.length, created: receipt.created }, 'share capture stored');
  return Response.json(
    { id: receipt.inboxItemId, created: receipt.created },
    { status: receipt.created ? 201 : 200, headers: { 'cache-control': 'no-store' } },
  );
}

export async function handleApiCapture({ request, owner, tokenId }: ApiRouteArgs, deps: CaptureRouteDeps): Promise<Response> {
  const contentType = request.headers.get('content-type') ?? '';
  const essence = contentType.split(';', 1)[0]?.trim().toLowerCase() ?? '';
  let body: z.infer<typeof apiCaptureJsonSchema>;
  let files: readonly File[] = [];

  if (essence === 'application/json') {
    body = apiCaptureJsonSchema.parse(await readJsonBody(request));
  } else if (essence === 'multipart/form-data') {
    const multipart = await readMultipart(request, CAPTURE_BODY_MAX_BYTES, 'files');
    const candidate: Record<string, string> = {};
    for (const key of API_CAPTURE_FIELDS) {
      const value = multipart.fields.get(key);
      if (value !== undefined) candidate[key] = value;
    }
    body = apiCaptureJsonSchema.parse(candidate);
    files = multipart.files;
  } else {
    throw new UnsupportedMediaTypeError('unsupported_content_type', 'Tipe konten tidak didukung');
  }

  const receipt = await storeCapture(
    owner,
    {
      sourceAdapter: 'api',
      clientCaptureId: body.clientCaptureId ?? deps.ids.uuidv7(),
      text: body.text,
      url: body.url ?? null,
      sourceLabel: body.sourceLabel ?? null,
    },
    files,
    deps,
  );
  // Capture contents stay out of logs; record only token identity, file count and creation flag (K7).
  deps.logger.info({ tokenId, created: receipt.created, files: files.length }, 'api capture stored');
  return Response.json(
    { id: receipt.inboxItemId },
    { status: receipt.created ? 201 : 200, headers: { 'cache-control': 'no-store' } },
  );
}

export async function handleInboxFileDownload({ request, auth }: ShareRouteArgs, deps: CaptureRouteDeps): Promise<Response> {
  const url = new URL(request.url);
  const fileId = INBOX_FILE_PATH.exec(url.pathname)?.[1];
  if (fileId === undefined) throw inboxFileNotFound();

  const file = await deps.uow.read(auth.scope, (tx) => deps.capture.file(tx, fileId));
  let body: ReadableStream<Uint8Array>;
  try {
    body = await deps.files.read(blobKey(auth.scope.ownerId, file.blobSha256));
  } catch (err) {
    if (err instanceof FileMissingError) deps.logger.error({ fileId }, 'inbox file is missing from storage');
    throw asAppError(err);
  }

  const inline =
    file.mime !== 'image/svg+xml' &&
    (file.mime.startsWith('image/') || file.mime === 'application/pdf') &&
    url.searchParams.get('download') !== '1';
  return new Response(body, {
    status: 200,
    headers: {
      'content-type': inline ? file.mime : 'application/octet-stream',
      'content-disposition': contentDisposition(inline ? 'inline' : 'attachment', file.filename),
      'content-length': String(file.size),
      'cache-control': 'private, no-store',
    },
  });
}
