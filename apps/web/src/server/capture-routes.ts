import { systemIds, ValidationError } from '@archlin/kernel';
import type { Ids, Logger, OwnerUnitOfWork } from '@archlin/kernel';
import { blobKey, CAPTURE_BODY_MAX_BYTES, captureUrlSchema } from '@archlin/platform/contracts';
import { FileMissingError } from '@archlin/platform/server';
import type { AuthContext, CaptureService, FileStorage, IncomingFile } from '@archlin/platform/server';
import { z } from 'zod';
import { getContainer } from './container';
import { AppError } from './errors';
import { asAppError, contentDisposition } from './file-routes';
import { readMultipart } from './multipart';

export interface CaptureRouteDeps {
  uow: OwnerUnitOfWork;
  capture: CaptureService;
  files: FileStorage;
  ids: Ids;
  logger: Logger;
}

export function captureRouteDeps(): CaptureRouteDeps {
  const { uow, capture, files, logger } = getContainer();
  return { uow, capture, files, ids: systemIds, logger };
}

interface ShareRouteArgs {
  request: Request;
  auth: AuthContext;
}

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

export async function handleShareCapture({ request, auth }: ShareRouteArgs, deps: CaptureRouteDeps): Promise<Response> {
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

  let incoming: IncomingFile[] = [];
  try {
    incoming = await stageCaptureFiles(files, deps.files);
    const receipt = await deps.capture.capture(auth.scope, {
      sourceAdapter: 'share',
      clientCaptureId: clientIdParsed.data,
      text: normalized.text,
      url: normalized.url,
      sourceLabel,
      files: incoming,
    });
    // Share payloads hold personal content, so only counts and outcome reach the log (K7).
    deps.logger.info({ files: incoming.length, created: receipt.created }, 'share capture stored');
    return Response.json(
      { id: receipt.inboxItemId, created: receipt.created },
      { status: receipt.created ? 201 : 200, headers: { 'cache-control': 'no-store' } },
    );
  } catch (err) {
    throw asAppError(err);
  } finally {
    for (const file of incoming) await deps.files.discard(file.staged);
  }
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
