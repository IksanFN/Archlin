import { createDatabase, createOwnerUnitOfWork } from '@archlin/db/runtime';
import { buildCaptureTargets, buildRegistry, systemIds } from '@archlin/kernel';
import type { OwnerScope } from '@archlin/kernel';
import { issueOwnerScope } from '@archlin/kernel/trusted';
import { createTwoOwnerDatabase } from '@archlin/testing/db';
import type { TestDbUrls } from '@archlin/testing/db';
import { createInMemoryStorage, FakeClock, noopLogger } from '@archlin/testing/fakes';
import { utf8 } from '@archlin/testing/files';
import { fixtureMigrations, fixtureModule } from '@archlin/testing/fixture-module';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { SearchHit } from '../../contracts';
import { createBlobService } from '../files';
import type { FileStorage } from '../files';
import { PLATFORM_EVENTS } from '../platform-events';
import type { RelatedHit, RelatedInput } from '../search/related';
import { createCaptureService } from './capture-service';
import type { CaptureInput, CaptureService } from './capture-service';

const registry = buildRegistry([fixtureModule], PLATFORM_EVENTS);
const clock = new FakeClock(new Date('2026-12-04T05:00:00.000Z'));
const SETTINGS = { duplicateThresholds: { semantic: 0.92, trigram: 0.8 } };

let urls: TestDbUrls;
let ownerA: string;
let ownerB: string;
let db: ReturnType<typeof createDatabase>;
let uow: ReturnType<typeof createOwnerUnitOfWork>;
let storage: FileStorage;
let asked: RelatedInput[];
let answer: RelatedHit[];
let service: CaptureService;

const scopeA = () => issueOwnerScope(ownerA);

beforeAll(async () => {
  ({ urls, ownerA, ownerB } = await createTwoOwnerDatabase({ extraSets: [fixtureMigrations] }));
  db = createDatabase({ connectionString: urls.app, applicationName: 'suggestions-test', max: 2 });
  uow = createOwnerUnitOfWork(db);
});

afterAll(async () => {
  await db.destroy();
});

beforeEach(() => {
  asked = [];
  answer = [];
  storage = createInMemoryStorage(clock);
  service = createCaptureService({
    uow,
    blobs: createBlobService({ registry, files: storage, clock }),
    targets: buildCaptureTargets([], []),
    registry,
    search: {
      async related(_scope, input) {
        asked.push(input);
        return { items: answer, degraded: ['semantic'] };
      },
    },
    settings: SETTINGS,
    clock,
    ids: systemIds,
    logger: noopLogger,
  });
});

const capture = async (patch: Partial<CaptureInput>): Promise<string> => {
  const receipt = await service.capture(scopeA(), {
    sourceAdapter: 'quick',
    clientCaptureId: crypto.randomUUID(),
    text: '',
    url: null,
    sourceLabel: null,
    files: [],
    ...patch,
  });
  return receipt.inboxItemId;
};

const suggestions = (inboxItemId: string, scope: OwnerScope = scopeA()) => service.suggestions(scope, { inboxItemId });

const hit = (title: string): SearchHit => ({
  entityId: crypto.randomUUID(),
  kind: 'fixture.item',
  title,
  icon: null,
  parentId: null,
  spaceSlug: 'kerja',
  spaceName: 'Kerja',
  breadcrumbs: [],
  snippet: [],
  reasons: ['keyword'],
  score: 1,
});

const scored = (title: string, semantic: number | null, trigram: number): RelatedHit => ({
  hit: hit(title),
  semantic,
  trigram,
});

describe('CaptureService.suggestions', () => {
  it('sends the first thousand code points and only treeable searchable kinds', async () => {
    const id = await capture({ text: `${'a'.repeat(999)}😀${'b'.repeat(4_000)}` });
    await suggestions(id);
    expect(asked).toEqual([{ text: `${'a'.repeat(999)}😀`, kinds: ['fixture.item'], limit: 3 }]);
  });

  it('sends the message text of a WhatsApp copy, without the date, time and sender of each line', async () => {
    await suggestions(await capture({ text: '[04/12/26 14.05] Rudi: server nginx mati\nmohon cek\n[04/12/26 14.06] Sari: sudah restart' }));
    expect(asked.map((input) => input.text)).toEqual(['server nginx mati\nmohon cek\nsudah restart']);
  });

  it('searches by the url when the capture has no text', async () => {
    await suggestions(await capture({ text: '  ', url: 'https://x.id/nginx' }));
    expect(asked.map((input) => input.text)).toEqual(['https://x.id/nginx']);
  });

  it('answers the related notes and passes on what was degraded', async () => {
    answer = [scored('Pertama', null, 0.3), scored('Kedua', null, 0.2)];
    const result = await suggestions(await capture({ text: 'nginx' }));
    expect(result).toEqual({ related: answer.map((item) => item.hit), possibleDuplicate: null, degraded: ['semantic'] });
  });

  it('flags a possible duplicate at the semantic or trigram threshold and not below', async () => {
    const id = await capture({ text: 'duplikat' });
    const flagged = async (semantic: number | null, trigram: number) => {
      answer = [scored('Calon', semantic, trigram)];
      return (await suggestions(id)).possibleDuplicate?.title ?? null;
    };
    expect(await flagged(0.92, 0.1)).toBe('Calon');
    expect(await flagged(0.919, 0.79)).toBeNull();
    expect(await flagged(null, 0.8)).toBe('Calon');
    expect(await flagged(null, 0.79)).toBeNull();
  });

  it('judges only the top note as a possible duplicate', async () => {
    answer = [scored('Teratas', null, 0.1), scored('Kedua', 0.99, 0.99)];
    expect((await suggestions(await capture({ text: 'urutan' }))).possibleDuplicate).toBeNull();
  });

  it('an item with neither text nor url gets no suggestions', async () => {
    const staged = await storage.stage(
      new ReadableStream({
        start(controller) {
          controller.enqueue(utf8('isi'));
          controller.close();
        },
      }),
      { maxBytes: 100 },
    );
    const id = await capture({ files: [{ filename: 'a.txt', declaredMime: 'text/plain', staged }] });
    expect(await suggestions(id)).toEqual({ related: [], possibleDuplicate: null, degraded: [] });
    expect(asked).toEqual([]);
  });

  it('owner B cannot ask about owner A items', async () => {
    const id = await capture({ text: 'milik A' });
    await expect(suggestions(id, issueOwnerScope(ownerB))).rejects.toMatchObject({ code: 'inbox_item_not_found' });
    expect(asked).toEqual([]);
  });
});
