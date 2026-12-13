import type { EmbeddingProvider } from '@archlin/platform/server';
import { describe, expect, it } from 'vitest';
import { createControllableClock, createEmbeddingSwitch, handleTestRequest } from './test-mode';
import type { TestModeContainer } from './test-mode';

const START = new Date('2026-11-11T01:00:00.000Z');

function readyStub(): EmbeddingProvider {
  return {
    modelKey: 'stub@1',
    dimensions: 4,
    maxInputTokens: 64,
    status: () => 'ready',
    warmUp: () => Promise.resolve(),
    countTokens: (text) => text.length,
    embedPassages: async (texts) => texts.map(() => [1, 0, 0, 0]),
    embedQuery: async () => [1, 0, 0, 0],
  };
}

// Only an embed round reads these, and the requests here stop at validation before it.
const unused = {
  db: undefined as never,
  uow: undefined as never,
  registry: undefined as never,
  searchIndexer: undefined as never,
  clock: undefined as never,
  logger: undefined as never,
  briefing: undefined as never,
};

const setup = (testMode: boolean, withSwitch = true) => {
  const testClock = createControllableClock(START);
  const sw = testMode && withSwitch ? createEmbeddingSwitch(readyStub()) : null;
  const container: TestModeContainer = {
    ...unused,
    env: { testMode },
    testClock: testMode ? testClock : null,
    embedding: sw ?? readyStub(),
    embeddingSwitch: sw,
  };
  return { container, testClock, embeddingSwitch: sw };
};

const post = (body: unknown, path = '/__test/clock', method = 'POST') =>
  new Request(`http://localhost:3000${path}`, {
    method,
    headers: { 'content-type': 'application/json' },
    ...(method === 'POST' ? { body: JSON.stringify(body) } : {}),
  });

describe('createControllableClock', () => {
  it('starts at the given time and moves only when told to', () => {
    const clock = createControllableClock(START);
    expect(clock.now()).toEqual(START);
    clock.advance(1500);
    expect(clock.now().toISOString()).toBe('2026-11-11T01:00:01.500Z');
    clock.set(new Date('2030-01-01T00:00:00.000Z'));
    expect(clock.now().toISOString()).toBe('2030-01-01T00:00:00.000Z');
  });

  it('returns copies so callers cannot move the clock through a Date', () => {
    const clock = createControllableClock(START);
    clock.now().setFullYear(1999);
    expect(clock.now()).toEqual(START);
  });
});

describe('createEmbeddingSwitch', () => {
  it('the embedding switch turns a ready provider unavailable and back', async () => {
    const inner = readyStub();
    const sw = createEmbeddingSwitch(inner);
    sw.setAvailable(false);
    expect(sw.status()).toBe('error');
    await expect(sw.embedQuery('x')).rejects.toMatchObject({ code: 'embedding_unavailable' });
    await expect(sw.embedPassages(['x'])).rejects.toMatchObject({ code: 'embedding_unavailable' });
    expect(() => sw.countTokens('x')).toThrow();
    sw.setAvailable(true);
    expect(sw.status()).toBe('ready');
    await expect(sw.embedQuery('x')).resolves.toEqual([1, 0, 0, 0]);
  });
});

describe('handleTestRequest', () => {
  it('is inert (404) when test mode is off', async () => {
    const { container } = setup(false);
    const response = await handleTestRequest(post({ advanceMs: 1000 }), container);
    expect(response.status).toBe(404);
  });

  it('test endpoints answer 404 outside test mode', async () => {
    const res = await handleTestRequest(new Request('http://x/__test/search/embed', { method: 'POST' }), {
      env: { testMode: false },
      testClock: null,
    } as never);
    expect(res.status).toBe(404);
    const emb = await handleTestRequest(post({ available: false }, '/__test/embedding'), {
      env: { testMode: false },
      testClock: null,
    } as never);
    expect(emb.status).toBe(404);
  });

  it('advances the clock and reports the new time', async () => {
    const { container, testClock } = setup(true);
    const response = await handleTestRequest(post({ advanceMs: 60_000 }), container);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ now: '2026-11-11T01:01:00.000Z' });
    expect(testClock.now().toISOString()).toBe('2026-11-11T01:01:00.000Z');
  });

  it('sets the clock to an absolute time', async () => {
    const { container } = setup(true);
    const response = await handleTestRequest(post({ setIso: '2027-02-03T04:05:06.000Z' }), container);
    expect(await response.json()).toEqual({ now: '2027-02-03T04:05:06.000Z' });
  });

  it.each([
    [{}],
    [{ advanceMs: 1, setIso: '2027-02-03T04:05:06.000Z' }],
    [{ advanceMs: -1 }],
    [{ advanceMs: 31_536_000_001 }],
    [{ advanceMs: 1, extra: true }],
    [{ setIso: 'besok' }],
  ])('rejects the body %o', async (body) => {
    const { container, testClock } = setup(true);
    const response = await handleTestRequest(post(body), container);
    expect(response.status).toBe(422);
    expect(testClock.now()).toEqual(START);
  });

  it('rejects malformed json and unknown paths or methods', async () => {
    const { container } = setup(true);
    const malformed = new Request('http://localhost:3000/__test/clock', { method: 'POST', body: '{nope' });
    expect((await handleTestRequest(malformed, container)).status).toBe(422);
    expect((await handleTestRequest(post({}, '/__test/other'), container)).status).toBe(404);
    expect((await handleTestRequest(post({}, '/__test/clock', 'GET'), container)).status).toBe(405);
  });

  it('toggles embedding availability and validates /__test/embedding requests', async () => {
    const { container } = setup(true);
    const off = await handleTestRequest(post({ available: false }, '/__test/embedding'), container);
    expect(off.status).toBe(200);
    expect(await off.json()).toEqual({ status: 'error' });

    const on = await handleTestRequest(post({ available: true }, '/__test/embedding'), container);
    expect(on.status).toBe(200);
    expect(await on.json()).toEqual({ status: 'ready' });

    expect((await handleTestRequest(post({ available: 'yes' }, '/__test/embedding'), container)).status).toBe(422);
    expect((await handleTestRequest(post({ available: true, extra: 1 }, '/__test/embedding'), container)).status).toBe(422);
    expect((await handleTestRequest(new Request('http://localhost:3000/__test/embedding', { method: 'POST', body: '{' }), container)).status).toBe(422);
    expect((await handleTestRequest(post({}, '/__test/embedding', 'GET'), container)).status).toBe(405);

    const noSwitch = setup(true, false);
    expect((await handleTestRequest(post({ available: false }, '/__test/embedding'), noSwitch.container)).status).toBe(404);
  });

  it('serves the notification endpoints only in test mode', async () => {
    const { container } = setup(false);
    for (const [path, method] of [
      ['/__test/notifications/run', 'POST'],
      ['/__test/notifications/sent', 'GET'],
      ['/__test/notifications/sent', 'POST'],
    ] as const) {
      expect((await handleTestRequest(post({}, path, method), container)).status).toBe(404);
    }
  });

  it('validates the method and body of the notification endpoints', async () => {
    const { container } = setup(true);
    expect((await handleTestRequest(post({}, '/__test/notifications/run', 'GET'), container)).status).toBe(405);
    expect((await handleTestRequest(post({}, '/__test/notifications/sent', 'PUT'), container)).status).toBe(405);
    expect((await handleTestRequest(post({ extra: true }, '/__test/notifications/run'), container)).status).toBe(422);
  });

  it('lists and clears recorded messages without touching the database', async () => {
    const { container } = setup(true);
    for (const method of ['GET', 'POST'] as const) {
      const response = await handleTestRequest(post({}, '/__test/notifications/sent', method), container);
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual([]);
    }
  });

  it('validates method and body on /__test/search/embed', async () => {
    const { container } = setup(true);
    expect((await handleTestRequest(post({}, '/__test/search/embed', 'GET'), container)).status).toBe(405);
    expect((await handleTestRequest(post({ extra: true }, '/__test/search/embed'), container)).status).toBe(422);
    expect(
      (await handleTestRequest(new Request('http://localhost:3000/__test/search/embed', { method: 'POST', body: '{' }), container)).status,
    ).toBe(422);
  });
});
