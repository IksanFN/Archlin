import { describe, expect, it } from 'vitest';
import {
  STALE_SENDING_MS,
  flushQueue,
  isDue,
  requireSentQueue,
  newQueuedCapture,
  outcomeOf,
  sendCapture,
  settle,
  shareCapture,
} from './capture-queue';
import type { CaptureStore, MetaKey, QueuedCapture, ShareDraft } from './capture-queue';

const draft = (text: string, files: File[] = []): ShareDraft => ({ title: '', text, url: '', files });

function memoryStore(): CaptureStore {
  const queue = new Map<string, QueuedCapture>();
  const meta = new Map<MetaKey, string>();
  return {
    async put(record) {
      queue.set(record.clientCaptureId, { ...record, files: [...record.files] });
    },
    async get(clientCaptureId) {
      return queue.get(clientCaptureId);
    },
    async all() {
      return [...queue.values()].sort(
        (a, b) => a.createdAt - b.createdAt || a.clientCaptureId.localeCompare(b.clientCaptureId),
      );
    },
    async delete(clientCaptureId) {
      queue.delete(clientCaptureId);
    },
    async clear() {
      queue.clear();
    },
    async getMeta(key) {
      return meta.get(key) ?? null;
    },
    async setMeta(key, value) {
      if (value === null) meta.delete(key);
      else meta.set(key, value);
    },
  };
}

describe('capture-queue', () => {
  it('settle keeps the record on a network error, a 5xx and a 401, and deletes it only on 200 or 201', async () => {
    const record = newQueuedCapture(draft('halo'), 'c1', null, 0);
    expect(settle(record, { kind: 'retry' }, 1)).toMatchObject({ kind: 'keep', record: { state: 'queued', attempts: 1, updatedAt: 1 } });
    expect(settle(record, { kind: 'auth' }, 1)).toMatchObject({ kind: 'keep', record: { state: 'auth_required', updatedAt: 1 } });
    expect(settle(record, { kind: 'saved', inboxItemId: 'i1' }, 1)).toEqual({ kind: 'delete', inboxItemId: 'i1' });

    expect(await outcomeOf(new Response('{}', { status: 503 }))).toEqual({ kind: 'retry' });
    expect(await outcomeOf(Response.json({ id: 'i1', created: false }, { status: 200 }))).toEqual({ kind: 'saved', inboxItemId: 'i1' });
    expect(await outcomeOf(Response.json({ id: 'i2', created: true }, { status: 201 }))).toEqual({ kind: 'saved', inboxItemId: 'i2' });
    expect(await outcomeOf(Response.json({ error: { code: 'capture_text_too_long' } }, { status: 422 }))).toEqual({
      kind: 'rejected',
      code: 'capture_text_too_long',
    });
    expect(await outcomeOf(new Response(null, { status: 429 }))).toEqual({ kind: 'retry' });
    expect(await outcomeOf(new Response(null, { status: 408 }))).toEqual({ kind: 'retry' });
    expect(await outcomeOf(new Response(null, { status: 401 }))).toEqual({ kind: 'auth' });
    expect(await outcomeOf(new Response(null, { status: 403 }))).toEqual({ kind: 'auth' });
  });

  it('a rejected record is never due again and keeps the server code', () => {
    const base = newQueuedCapture(draft('terlalu panjang'), 'c1', null, 0);
    const settled = settle(base, { kind: 'rejected', code: 'capture_text_too_long' }, 10);
    expect(settled.kind).toBe('keep');
    if (settled.kind !== 'keep') return;
    expect(settled.record.rejection).toBe('capture_text_too_long');
    for (const reason of ['share', 'sync', 'app', 'manual'] as const) {
      expect(isDue(settled.record, 1_000_000, reason)).toBe(false);
    }
  });

  it('flush sends due records once each in creation order and leaves auth_required ones for an app flush', async () => {
    const store = memoryStore();
    await store.put(newQueuedCapture(draft('satu'), 'c1', null, 10));
    await store.put({ ...newQueuedCapture(draft('dua'), 'c2', null, 20), state: 'auth_required', updatedAt: 20 });
    await store.put(newQueuedCapture(draft('tiga'), 'c3', null, 30));

    const seenSync: string[] = [];
    const seenSendingState: string[] = [];
    const syncResult = await flushQueue(
      store,
      async (record) => {
        seenSync.push(record.clientCaptureId);
        const stored = await store.get(record.clientCaptureId);
        if (stored) seenSendingState.push(stored.state);
        return { kind: 'saved', inboxItemId: `inbox-${record.clientCaptureId}` };
      },
      'sync',
      () => 100,
    );

    expect(seenSync).toEqual(['c1', 'c3']);
    expect(seenSendingState).toEqual(['sending', 'sending']);
    expect(syncResult.remaining).toBe(1);
    expect([...syncResult.saved.entries()]).toEqual([
      ['c1', 'inbox-c1'],
      ['c3', 'inbox-c3'],
    ]);

    const seenApp: string[] = [];
    const appResult = await flushQueue(
      store,
      async (record) => {
        seenApp.push(record.clientCaptureId);
        return { kind: 'saved', inboxItemId: `inbox-${record.clientCaptureId}` };
      },
      'app',
      () => 200,
    );

    expect(seenApp).toEqual(['c2']);
    expect(appResult.remaining).toBe(0);
    expect(await store.all()).toEqual([]);
  });

  it('a record stuck in sending for over a minute is due again', () => {
    const sending: QueuedCapture = { ...newQueuedCapture(draft('halo'), 'c1', null, 0), state: 'sending', updatedAt: 1_000 };
    expect(isDue(sending, 1_000 + STALE_SENDING_MS, 'sync')).toBe(false);
    expect(isDue(sending, 1_000 + STALE_SENDING_MS + 1, 'sync')).toBe(true);
  });

  it('sendCapture posts the stable clientCaptureId, the fields and the files', async () => {
    let seen: FormData | undefined;
    let seenInit: RequestInit | undefined;
    const fetcher: typeof fetch = async (_url, init) => {
      seenInit = init;
      seen = init?.body as FormData;
      return Response.json({ id: 'i1', created: true }, { status: 201 });
    };
    const outcome = await sendCapture(
      newQueuedCapture(draft('halo', [new File(['x'], 'a.txt', { type: 'text/plain' })]), 'c1', 'Grup WA', 0),
      fetcher,
      1_000,
    );
    expect(outcome).toEqual({ kind: 'saved', inboxItemId: 'i1' });
    expect(seenInit?.credentials).toBe('same-origin');
    expect(seenInit?.redirect).toBe('manual');
    expect(seen?.get('clientCaptureId')).toBe('c1');
    expect(seen?.get('sourceLabel')).toBe('Grup WA');
    expect(seen?.get('text')).toBe('halo');
    expect((seen?.getAll('files')[0] as File).name).toBe('a.txt');
  });

  it('sendCapture says the source was typed on the device only when it was', async () => {
    const sent: (FormDataEntryValue | null)[] = [];
    const fetcher: typeof fetch = async (_url, init) => {
      sent.push((init?.body as FormData).get('sourceEdited'));
      return Response.json({ id: 'i1' }, { status: 201 });
    };
    const untouched = newQueuedCapture(draft('halo'), 'c1', 'Label bawaan', 0);
    await sendCapture(untouched, fetcher, 1_000);
    await sendCapture({ ...untouched, sourceEdited: true }, fetcher, 1_000);
    expect(sent).toEqual([null, '1']);
  });

  it('sendCapture maps a timeout to retry', async () => {
    const fetcher: typeof fetch = (_url, init) =>
      new Promise((_, reject) => {
        init?.signal?.addEventListener('abort', () => reject(init.signal?.reason ?? new Error('aborted')), { once: true });
      });
    const outcome = await sendCapture(newQueuedCapture(draft('halo'), 'c1', null, 0), fetcher, 10);
    expect(outcome).toEqual({ kind: 'retry' });
  });
});

describe('flushQueue and a cleared queue', () => {
  it('does not put back a record removed while it was being sent', async () => {
    const store = memoryStore();
    await store.put(newQueuedCapture(draft('halo'), 'c1', null, 0));
    await flushQueue(store, async () => {
      await store.clear();
      return { kind: 'auth' };
    }, 'app', () => 1);
    expect(await store.all()).toEqual([]);
  });

  it('does not resurrect or send a record removed before its turn', async () => {
    const store = memoryStore();
    await store.put(newQueuedCapture(draft('satu'), 'c1', null, 0));
    await store.put(newQueuedCapture(draft('dua'), 'c2', null, 1));
    const sent: string[] = [];
    await flushQueue(store, async (record) => {
      sent.push(record.clientCaptureId);
      await store.delete('c2');
      return { kind: 'retry' };
    }, 'app', () => 2);
    expect(sent).toEqual(['c1']);
    expect((await store.all()).map((record) => record.clientCaptureId)).toEqual(['c1']);
  });
});

describe('shareCapture', () => {
  const brokenStore = (): CaptureStore => ({
    ...memoryStore(),
    put: () => Promise.reject(new DOMException('quota', 'QuotaExceededError')),
  });

  it('sends a share the device cannot store, and reports it saved when the server takes it', async () => {
    const sent: string[] = [];
    const result = await shareCapture(brokenStore(), newQueuedCapture(draft('halo'), 'c1', null, 0), async (record) => {
      sent.push(record.clientCaptureId);
      return { kind: 'saved', inboxItemId: 'i1' };
    }, () => 1);
    expect(sent).toEqual(['c1']);
    expect(result).toEqual({ kind: 'saved', inboxItemId: 'i1' });
  });

  it('reports a share that is neither stored nor taken by the server as unsaved', async () => {
    const result = await shareCapture(brokenStore(), newQueuedCapture(draft('halo'), 'c1', null, 0), async () => ({ kind: 'retry' }), () => 1);
    expect(result).toEqual({ kind: 'unsaved' });
  });

  it('keeps a stored share the server did not take for the next flush, and drops a saved one', async () => {
    const store = memoryStore();
    expect(await shareCapture(store, newQueuedCapture(draft('satu'), 'c1', null, 0), async () => ({ kind: 'retry' }), () => 1)).toEqual({
      kind: 'kept',
    });
    expect(await store.get('c1')).toMatchObject({ state: 'queued', attempts: 1 });

    expect(
      await shareCapture(store, newQueuedCapture(draft('dua'), 'c2', null, 0), async () => ({ kind: 'saved', inboxItemId: 'i2' }), () => 1),
    ).toEqual({ kind: 'saved', inboxItemId: 'i2' });
    expect(await store.get('c2')).toBeUndefined();
  });
});

describe('background sync', () => {
  it('fails while a capture still waits to be sent, so the browser schedules the sync again', async () => {
    const store = memoryStore();
    await store.put({ ...newQueuedCapture(draft('halo'), 'c1', null, 0), state: 'queued' });
    await expect(requireSentQueue(store)).rejects.toThrow();
    await store.put({ ...newQueuedCapture(draft('halo'), 'c1', null, 0), state: 'sending' });
    await expect(requireSentQueue(store)).rejects.toThrow();
  });

  it('succeeds when only captures that a sync cannot send are left', async () => {
    const store = memoryStore();
    await store.put({ ...newQueuedCapture(draft('satu'), 'c1', null, 0), state: 'auth_required' });
    await store.put({ ...newQueuedCapture(draft('dua'), 'c2', null, 1), state: 'rejected' });
    await expect(requireSentQueue(store)).resolves.toBeUndefined();
  });
});
