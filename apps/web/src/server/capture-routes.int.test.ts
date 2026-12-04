import { createDatabase, createOwnerUnitOfWork } from '@archlin/db/runtime';
import { buildCaptureTargets, buildRegistry, systemIds, UnauthorizedError } from '@archlin/kernel';
import type { Logger } from '@archlin/kernel';
import { issueOwnerScope } from '@archlin/kernel/trusted';
import { knowledgeMigrations } from '@archlin/modules-knowledge/migrations';
import { createKnowledgeCaptureTargets, createKnowledgeModule } from '@archlin/modules-knowledge/server';
import { CAPTURE_BODY_MAX_BYTES } from '@archlin/platform/contracts';
import {
  PLATFORM_EVENTS,
  createBlobService,
  createCaptureService,
  createEventPublisher,
  createLinkService,
  createLocalDiskStorage,
  createSearchIndexer,
  createTagService,
  createTreeService,
  platformHandlers,
} from '@archlin/platform/server';
import type { AuthContext, CaptureService } from '@archlin/platform/server';
import { SENTINEL } from '@archlin/testing/auth';
import { createTwoOwnerDatabase } from '@archlin/testing/db';
import type { TestDbUrls } from '@archlin/testing/db';
import { FakeClock, noRelatedSearch } from '@archlin/testing/fakes';
import { PNG_BYTES, docxFixture, pdfFixture, utf8 } from '@archlin/testing/files';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { captureSettings } from '../../../../archlin.config';
import { handleInboxFileDownload, handleShareCapture } from './capture-routes';
import type { CaptureRouteDeps } from './capture-routes';
import { SESSION_COOKIE } from './cookie-names';
import { authedStreamRoute } from './route-wrappers';
import type { RouteDeps } from './route-wrappers';

const ORIGIN = 'http://localhost:3000';
const NOW = new Date('2026-12-04T08:00:00.000Z');
const SESSIONS = new Map<string, string>();

const clock = new FakeClock(NOW);
const registry = buildRegistry([createKnowledgeModule({ ids: systemIds })], PLATFORM_EVENTS, platformHandlers({ clock }));
const searchIndexer = createSearchIndexer({ registry, clock });
const publisher = createEventPublisher({ registry, ids: systemIds, clock });
const tree = createTreeService({ registry, publisher, clock, ids: systemIds });
const tags = createTagService({ tree, ids: systemIds, clock });
const links = createLinkService({ registry, ids: systemIds, clock });

let urls: TestDbUrls;
let ownerA: string;
let ownerB: string;
let db: ReturnType<typeof createDatabase>;
let uow: ReturnType<typeof createOwnerUnitOfWork>;
let filesRoot: string;
let storage: ReturnType<typeof createLocalDiskStorage>;
let capture: CaptureService;
let logged: Record<string, unknown>[];
let logger: Logger;

beforeAll(async () => {
  ({ urls, ownerA, ownerB } = await createTwoOwnerDatabase({ extraSets: [knowledgeMigrations] }));
  db = createDatabase({ connectionString: urls.app, applicationName: 'capture-routes-test', max: 4 });
  uow = createOwnerUnitOfWork(db);
  SESSIONS.set('session-a', ownerA);
  SESSIONS.set('session-b', ownerB);
  filesRoot = await mkdtemp(join(tmpdir(), 'archlin-capture-routes-'));
  storage = createLocalDiskStorage(filesRoot);
  const blobs = createBlobService({ registry, files: storage, clock });
  const targets = buildCaptureTargets(
    registry.moduleIds,
    createKnowledgeCaptureTargets({ tree, tags, links, blobs, search: searchIndexer, publisher, clock, ids: systemIds }),
  );
  capture = createCaptureService({
    uow,
    blobs,
    targets,
    registry,
    search: noRelatedSearch,
    settings: captureSettings,
    clock,
    ids: systemIds,
    logger: { debug: () => undefined, info: (o) => void logged.push({ ...o }), warn: (o) => void logged.push({ ...o }), error: (o) => void logged.push({ ...o }), child: () => logger },
  });
});

afterAll(async () => {
  await db.destroy();
  await rm(filesRoot, { recursive: true, force: true });
});

beforeEach(async () => {
  logged = [];
  const logSink: Logger = {
    debug: () => undefined,
    info: (obj) => void logged.push({ ...obj }),
    warn: (obj) => void logged.push({ ...obj }),
    error: (obj) => void logged.push({ ...obj }),
    child: () => logSink,
  };
  logger = logSink;
  const client = new pg.Client({ connectionString: urls.migrator });
  await client.connect();
  try {
    await client.query('DELETE FROM public.inbox_item_files');
    await client.query('DELETE FROM public.inbox_items');
    await client.query('DELETE FROM public.entities');
    await client.query('DELETE FROM public.spaces');
    await client.query('DELETE FROM public.blobs');
  } finally {
    await client.end();
  }
});

const routeDeps: RouteDeps = {
  auth: {
    async authenticate(token): Promise<AuthContext> {
      const owner = SESSIONS.get(token);
      if (owner === undefined) throw new UnauthorizedError();
      return { scope: issueOwnerScope(owner), sessionPublicId: 'test', reauthUntil: null };
    },
    async authenticateApiToken() {
      throw new UnauthorizedError();
    },
  },
  clock,
  get logger() {
    return logger;
  },
};

const captureDeps = (): CaptureRouteDeps => ({ uow, capture, files: storage, ids: systemIds, logger });

function shareForm(options: {
  clientCaptureId?: string | null;
  title?: string;
  text?: string;
  url?: string;
  sourceLabel?: string;
  files?: File[];
}): FormData {
  const form = new FormData();
  if (options.clientCaptureId !== null) form.set('clientCaptureId', options.clientCaptureId ?? systemIds.uuidv7());
  if (options.title !== undefined) form.set('title', options.title);
  if (options.text !== undefined) form.set('text', options.text);
  if (options.url !== undefined) form.set('url', options.url);
  if (options.sourceLabel !== undefined) form.set('sourceLabel', options.sourceLabel);
  for (const file of options.files ?? []) form.append('files', file);
  return form;
}

const png = (name = 'foto.png') => new File([Buffer.from(PNG_BYTES)], name, { type: 'image/png' });
const pdf = (name = 'laporan.pdf') => new File([Buffer.from(pdfFixture('Halo'))], name, { type: 'application/pdf' });
const docx = (name = 'catatan.docx') =>
  new File([Buffer.from(docxFixture(['Halo']))], name, {
    type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  });

async function share(body: BodyInit, session: string | null = 'session-a', headers: Record<string, string> = {}): Promise<Response> {
  const allHeaders: Record<string, string> = { ...headers };
  if (session !== null) allHeaders.cookie = `${SESSION_COOKIE}=${session}`;
  const request = new Request(`${ORIGIN}/capture/share`, {
    method: 'POST',
    headers: allHeaders,
    body,
    duplex: 'half',
  } as RequestInit);
  return authedStreamRoute((args) => handleShareCapture(args, captureDeps()), routeDeps)({ request });
}

async function downloadInboxFile(fileId: string, query = '', session: string | null = 'session-a'): Promise<Response> {
  const headers: Record<string, string> = session === null ? {} : { cookie: `${SESSION_COOKIE}=${session}` };
  const request = new Request(`${ORIGIN}/files/inbox/${fileId}${query === '' ? '' : `?${query}`}`, { headers });
  return authedStreamRoute((args) => handleInboxFileDownload(args, captureDeps()), routeDeps)({ request });
}

async function stagingKeys(): Promise<string[]> {
  const keys: string[] = [];
  for await (const entry of storage.list('staging')) keys.push(entry.key);
  return keys;
}

const json = async <T>(response: Response): Promise<T> => (await response.json()) as T;

describe('share capture and inbox files', () => {
  it('a share with text and two files is stored and answers 201; the same clientCaptureId answers 200', async () => {
    const form = shareForm({ text: 'Server down', files: [png('foto.png'), pdf('laporan.pdf')] });
    const first = await share(form, 'session-a');
    expect(first.status).toBe(201);
    expect(first.headers.get('cache-control')).toBe('no-store');
    const firstBody = await json<{ id: string; created: boolean }>(first);
    expect(firstBody.created).toBe(true);

    const again = await share(
      shareForm({
        text: 'Server down',
        files: [png('foto.png'), pdf('laporan.pdf')],
        clientCaptureId: form.get('clientCaptureId') as string,
      }),
      'session-a',
    );
    expect(again.status).toBe(200);
    expect(await json<{ id: string; created: boolean }>(again)).toEqual({ id: firstBody.id, created: false });
  });

  it('without a session answers 401', async () => {
    const res = await share(shareForm({ text: 'Halo' }), null);
    expect(res.status).toBe(401);
  });

  it('a body over 20 MB answers 413, with or without content-length', async () => {
    const declared = await share(shareForm({ text: 'kecil' }), 'session-a', {
      'content-length': String(CAPTURE_BODY_MAX_BYTES + 1),
    });
    expect(declared.status).toBe(413);
    expect((await json<{ error: { code: string } }>(declared)).error.code).toBe('payload_too_large');

    const chunk = new Uint8Array(1024 * 1024);
    let sent = 0;
    const oversizedStream = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (sent > CAPTURE_BODY_MAX_BYTES) {
          controller.close();
          return;
        }
        sent += chunk.byteLength;
        controller.enqueue(chunk);
      },
    });
    const chunked = await share(oversizedStream, 'session-a', {
      'content-type': 'multipart/form-data; boundary=----archlin-test-boundary',
    });
    expect(chunked.status).toBe(413);
    expect((await json<{ error: { code: string } }>(chunked)).error.code).toBe('payload_too_large');
  });

  it('six files answer 422 too_many_files, an svg 415, a missing clientCaptureId 422, a json body 415', async () => {
    const six = await share(shareForm({ files: [png('1.png'), png('2.png'), png('3.png'), png('4.png'), png('5.png'), png('6.png')] }));
    expect([six.status, (await json<{ error: { code: string } }>(six)).error.code]).toEqual([422, 'too_many_files']);

    const svgFile = new File([Buffer.from(utf8('<svg xmlns="http://www.w3.org/2000/svg"/>'))], 'gambar.svg', {
      type: 'image/svg+xml',
    });
    const svg = await share(shareForm({ files: [svgFile] }));
    expect([svg.status, (await json<{ error: { code: string } }>(svg)).error.code]).toEqual([415, 'unsupported_file_type']);

    const missingId = await share(shareForm({ clientCaptureId: null, text: 'Halo' }));
    expect([missingId.status, (await json<{ error: { code: string } }>(missingId)).error.code]).toEqual([422, 'invalid_input']);

    const jsonBody = await share(JSON.stringify({ text: 'Halo' }), 'session-a', { 'content-type': 'application/json' });
    expect([jsonBody.status, (await json<{ error: { code: string } }>(jsonBody)).error.code]).toEqual([
      415,
      'unsupported_content_type',
    ]);
  });

  it('leaves nothing in staging after success or failure', async () => {
    const ok = await share(shareForm({ text: 'Sukses', files: [png('ok.png')] }));
    expect(ok.status).toBe(201);
    expect(await stagingKeys()).toEqual([]);

    const svgFile = new File([Buffer.from(utf8('<svg xmlns="http://www.w3.org/2000/svg"/>'))], 'bad.svg', {
      type: 'image/svg+xml',
    });
    const bad = await share(shareForm({ text: 'Gagal', files: [png('ok.png'), svgFile] }));
    expect(bad.status).toBe(415);
    expect(await stagingKeys()).toEqual([]);
  });

  it('serves an inbox image inline and a docx as a download, only to its owner', async () => {
    const res = await share(shareForm({ files: [png('foto.png'), docx('catatan.docx')] }));
    const { id } = await json<{ id: string }>(res);
    const view = await uow.read(issueOwnerScope(ownerA), (tx) => capture.item(tx, id));
    const imageFile = view.files.find((f) => f.filename === 'foto.png');
    const docxFile = view.files.find((f) => f.filename === 'catatan.docx');
    if (!imageFile || !docxFile) throw new Error('expected both uploaded files on the inbox item');

    const imgRes = await downloadInboxFile(imageFile.id);
    expect(imgRes.status).toBe(200);
    expect(imgRes.headers.get('content-type')).toBe('image/png');
    expect(imgRes.headers.get('content-disposition')?.split(';')[0]).toBe('inline');
    expect(imgRes.headers.get('cache-control')).toBe('private, no-store');
    expect(Number(imgRes.headers.get('content-length'))).toBe(PNG_BYTES.byteLength);

    const imgDownload = await downloadInboxFile(imageFile.id, 'download=1');
    expect(imgDownload.headers.get('content-disposition')?.split(';')[0]).toBe('attachment');

    const docxRes = await downloadInboxFile(docxFile.id);
    expect(docxRes.status).toBe(200);
    expect(docxRes.headers.get('content-type')).toBe('application/octet-stream');
    expect(docxRes.headers.get('content-disposition')?.split(';')[0]).toBe('attachment');

    const otherOwner = await downloadInboxFile(imageFile.id, '', 'session-b');
    expect([otherOwner.status, (await json<{ error: { code: string } }>(otherOwner)).error.code]).toEqual([
      404,
      'inbox_file_not_found',
    ]);

    const badPath = await downloadInboxFile('bukan-uuid');
    expect([badPath.status, (await json<{ error: { code: string } }>(badPath)).error.code]).toEqual([404, 'inbox_file_not_found']);
  });

  it('logs only counts, never the shared text or file name', async () => {
    const sentinelFile = `${SENTINEL}-gaji.pdf`;
    await share(
      shareForm({
        text: `Pesan ${SENTINEL}`,
        sourceLabel: `Grup ${SENTINEL}`,
        url: `https://example.com/${SENTINEL}`,
        files: [pdf(sentinelFile)],
      }),
    );
    const dumped = JSON.stringify(logged);
    expect(logged.some((entry) => entry.created === true && entry.files === 1)).toBe(true);
    expect(dumped).not.toContain(SENTINEL);
  });
});
