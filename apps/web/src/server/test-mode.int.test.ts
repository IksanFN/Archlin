import { createBriefingService } from '@archlin/platform/server';
import type { EmbeddingProvider } from '@archlin/platform/server';
import { createNotificationHarness } from '@archlin/testing/notifications';
import type { NotificationHarness } from '@archlin/testing/notifications';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { handleTestRequest } from './test-mode';
import type { TestModeContainer } from './test-mode';

const embedding = { modelKey: 'stub@1', status: () => 'off' } as unknown as EmbeddingProvider;

let h: NotificationHarness;
let container: TestModeContainer;

beforeAll(async () => {
  h = await createNotificationHarness();
  container = {
    env: { testMode: true },
    testClock: h.clock,
    clock: h.clock,
    db: h.db,
    uow: h.uow,
    registry: h.registry,
    logger: h.deps.logger,
    embedding,
    embeddingSwitch: null,
    searchIndexer: undefined as never,
    briefing: createBriefingService({ ...h.briefingDeps, registry: h.registry }),
  };
});

afterAll(async () => {
  await h.close();
});

beforeEach(async () => {
  await h.reset();
  // The endpoint has to report the channels itself, as a running worker would.
  await h.asMigrator('delete from public.worker_status');
  await handleTestRequest(request('/__test/notifications/sent'), container);
});

const request = (path: string, method = 'POST') => new Request(`http://localhost:3100${path}`, { method });

const run = async () => (await handleTestRequest(request('/__test/notifications/run'), container)).json();

const sent = async () => (await handleTestRequest(request('/__test/notifications/sent', 'GET'), container)).json();

describe('POST /__test/notifications/run', () => {
  it('queues the due digest and reminder once and records what each device would receive', async () => {
    const device = await h.subscribe('laptop');
    await h.pin('Deploy ke production');
    const reminded = await h.remind('Perpanjang domain', '2026-12-11', '07:00');
    h.clock.set(new Date('2026-12-11T01:00:00.000Z'));

    expect(await run()).toEqual({ queued: 2, sent: 2 });
    expect(await sent()).toEqual(
      expect.arrayContaining([
        { channel: 'webpush', targetId: device, title: 'Hari ini', body: '1 wajib dibaca', url: '/', tag: 'digest:2026-12-11' },
        {
          channel: 'webpush',
          targetId: device,
          title: 'Pengingat',
          body: '1 catatan menunggu',
          url: `/n/${reminded}`,
          tag: expect.stringMatching(/^once:/),
        },
      ]),
    );

    expect(await run()).toEqual({ queued: 0, sent: 0 });
    expect(await sent()).toHaveLength(2);
    expect(await (await handleTestRequest(request('/__test/notifications/sent'), container)).json()).toEqual([]);
  });
});
