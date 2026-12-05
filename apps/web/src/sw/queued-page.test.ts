import { SOURCE_LABEL_MAX_CHARS } from '@archlin/platform/contracts';
import { ARCHLIN_MARK, ARCHLIN_MARK_TIGHT_VIEW_BOX } from '@archlin/ui/lib/archlin-mark';
import { describe, expect, it } from 'vitest';
import { messages } from '../i18n/id';
import { newQueuedCapture } from './capture-queue';
import type { CaptureStore, MetaKey, QueuedCapture } from './capture-queue';
import { isSameOriginReferrer, performQueuedAction, readQueuedAction, renderQueuedPage } from './queued-page';
import type { QueuedPageModel } from './queued-page';

const model: QueuedPageModel = { focus: null, waiting: 0, notice: null, stylesheet: null, theme: 'dark' };

function record(over: Partial<QueuedCapture> & { files?: QueuedCapture['files'] } = {}): QueuedCapture {
  return { ...newQueuedCapture({ title: '', text: 'halo', url: '', files: [] }, 'c1', null, 0), ...over };
}

const file = (name: string) => ({ name, type: 'image/png', blob: new Blob(['x']) });

function memoryStore(...records: QueuedCapture[]): CaptureStore {
  const rows = new Map(records.map((row) => [row.clientCaptureId, row]));
  const meta = new Map<MetaKey, string>();
  return {
    put: async (row) => void rows.set(row.clientCaptureId, row),
    get: async (id) => rows.get(id),
    all: async () => [...rows.values()],
    delete: async (id) => void rows.delete(id),
    clear: async () => rows.clear(),
    getMeta: async (key) => meta.get(key) ?? null,
    setMeta: async (key, value) => void (value === null ? meta.delete(key) : meta.set(key, value)),
  };
}

const form = (entries: Record<string, string>) => {
  const data = new FormData();
  for (const [name, value] of Object.entries(entries)) data.set(name, value);
  return data;
};

describe('renderQueuedPage', () => {
  it('escapes the shared text, the file names and the label', () => {
    const focus = record({ text: '<script>alert(1)</script>', sourceLabel: '"><img src=x>', files: [file('<b>.png')] });
    const html = renderQueuedPage({ ...model, focus });
    expect(html).not.toContain('<script>alert(1)');
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(html).not.toContain('"><img');
    expect(html).not.toContain('<b>.png');
  });

  it('offers remove only for a rejected record and sign-in only for auth_required', () => {
    const waiting = renderQueuedPage({ ...model, focus: record(), waiting: 1 });
    expect(waiting).toContain(messages.capture.queued.waitingState);
    expect(waiting).toContain(messages.capture.queued.retry);
    expect(waiting).not.toContain(messages.capture.queued.remove);
    expect(waiting).not.toContain('href="/login"');

    const auth = renderQueuedPage({ ...model, focus: record({ state: 'auth_required' }), waiting: 1 });
    expect(auth).toContain(messages.capture.queued.authState);
    expect(auth).toContain('href="/login"');
    expect(auth).toContain(messages.capture.queued.retry);
    expect(auth).not.toContain(messages.capture.queued.remove);
  });

  it('keeps the whole rejected text selectable and drops the controls that would do nothing', () => {
    const text = `${'baris panjang\n'.repeat(40)}<akhir>`;
    const html = renderQueuedPage({ ...model, focus: record({ state: 'rejected', rejection: 'capture_text_too_long', text }) });
    expect(html).toContain(messages.capture.queued.rejectedTitle);
    expect(html).toContain(messages.errors.codes.capture_text_too_long);
    expect(html).toMatch(/<textarea[^>]*readonly/);
    expect(html).toContain('&lt;akhir&gt;</textarea>');
    expect(html).toContain(messages.capture.queued.remove);
    expect(html).not.toContain(messages.capture.queued.retry);
    expect(html).not.toContain('name="sourceLabel"');
  });

  it('has its own line for a rejection code it does not know', () => {
    const html = renderQueuedPage({ ...model, focus: record({ state: 'rejected', rejection: 'rejected' }) });
    expect(html).toContain(messages.capture.queued.rejectedUnknown);
  });

  it('says when the item has left the device and when a share could not be read', () => {
    expect(renderQueuedPage(model)).toContain(messages.capture.queued.goneTitle);
    expect(renderQueuedPage({ ...model, notice: 'unreadable' })).toContain(messages.capture.queued.unreadableTitle);
  });

  it('says a share the device could not store was not saved, without claiming it was kept', () => {
    const html = renderQueuedPage({ ...model, notice: 'unsaved' });
    expect(html).toContain(messages.capture.queued.unsavedTitle);
    expect(html).not.toContain(messages.capture.queued.title);
  });

  it('says a share from another site was refused, without claiming it was kept', () => {
    const html = renderQueuedPage({ ...model, notice: 'foreign' });
    expect(html).toContain(messages.capture.queued.foreignTitle);
    expect(html).not.toContain(messages.capture.queued.title);
  });

  it('gives every icon its own size, so a page without the stylesheet is not filled by one', () => {
    const pages = [
      renderQueuedPage({ ...model, focus: record(), waiting: 1 }),
      renderQueuedPage({ ...model, focus: record({ state: 'rejected', rejection: 'rejected' }) }),
      renderQueuedPage(model),
    ];
    for (const html of pages) {
      const icons = html.match(/<svg\b[^>]*>/g) ?? [];
      expect(icons.length).toBeGreaterThan(0);
      for (const icon of icons) expect(icon).toMatch(/ width="\d+" height="\d+"/);
    }
  });

  it('puts the Archlin mark beside the app line, as the confirmation page does', () => {
    const html = renderQueuedPage(model);
    for (const path of ARCHLIN_MARK.paths) expect(html).toContain(`<path d="${path}"/>`);
    expect(html).toContain(`viewBox="${ARCHLIN_MARK_TIGHT_VIEW_BOX}"`);
  });

  it('names the stylesheet and theme it was given and carries no script or inline style', () => {
    const html = renderQueuedPage({ ...model, focus: record(), waiting: 2, stylesheet: '/assets/app-1a2b.css', theme: 'light' });
    expect(html).toContain('<link rel="stylesheet" href="/assets/app-1a2b.css">');
    expect(html).toContain('data-theme="light"');
    expect(html).toContain('<link rel="icon" href="/favicon.svg" type="image/svg+xml">');
    expect(html).toContain(messages.capture.queued.pending(2));
    expect(html).not.toMatch(/<script/i);
    expect(html).not.toMatch(/<style|\sstyle=/i);
  });
});

describe('queued page actions', () => {
  it('reads only the three actions with a cid', () => {
    expect(readQueuedAction(form({ action: 'retry', cid: 'c1' }))).toEqual({ action: 'retry', cid: 'c1' });
    expect(readQueuedAction(form({ action: 'remove', cid: 'c1' }))).toEqual({ action: 'remove', cid: 'c1' });
    expect(readQueuedAction(form({ action: 'source', cid: 'c1', sourceLabel: 'Grup WA' }))).toEqual({ action: 'source', cid: 'c1', sourceLabel: 'Grup WA' });
    expect(readQueuedAction(form({ action: 'erase', cid: 'c1' }))).toBeNull();
    expect(readQueuedAction(form({ action: 'retry' }))).toBeNull();
  });

  it('marks the source as typed on the device only once it differs', async () => {
    const store = memoryStore(record({ sourceLabel: 'Label bawaan' }));
    const noFlush = async () => new Map<string, string>();
    await performQueuedAction({ action: 'source', cid: 'c1', sourceLabel: 'Label bawaan' }, store, noFlush);
    expect((await store.get('c1'))?.sourceEdited).toBeFalsy();
    await performQueuedAction({ action: 'source', cid: 'c1', sourceLabel: '' }, store, noFlush);
    expect((await store.get('c1'))?.sourceEdited).toBe(true);
    await performQueuedAction({ action: 'source', cid: 'c1', sourceLabel: '' }, store, noFlush);
    expect((await store.get('c1'))?.sourceEdited).toBe(true);
  });

  it('trims and bounds the source label like the server and remembers it for the next share', async () => {
    const store = memoryStore(record());
    const noFlush = async () => new Map<string, string>();
    const long = `  ${'é'.repeat(SOURCE_LABEL_MAX_CHARS + 5)}  `;
    expect(await performQueuedAction({ action: 'source', cid: 'c1', sourceLabel: long }, store, noFlush)).toBe('/capture/share/queued?cid=c1');
    expect((await store.get('c1'))?.sourceLabel).toBe('é'.repeat(SOURCE_LABEL_MAX_CHARS));
    expect(await store.getMeta('lastSourceLabel')).toBe('é'.repeat(SOURCE_LABEL_MAX_CHARS));
    await performQueuedAction({ action: 'source', cid: 'c1', sourceLabel: '   ' }, store, noFlush);
    expect((await store.get('c1'))?.sourceLabel).toBeNull();
    expect(await store.getMeta('lastSourceLabel')).toBeNull();
  });

  it('goes to the confirmation only when the retry saved that record', async () => {
    const store = memoryStore(record());
    expect(await performQueuedAction({ action: 'retry', cid: 'c1' }, store, async () => new Map([['c1', 'i1']]))).toBe('/capture/share/done?id=i1');
    expect(await performQueuedAction({ action: 'retry', cid: 'c1' }, store, async () => new Map([['c2', 'i2']]))).toBe('/capture/share/queued?cid=c1');
  });

  it('removes a record only when the server rejected it', async () => {
    const store = memoryStore(record(), record({ clientCaptureId: 'c2', state: 'rejected' }));
    const noFlush = async () => new Map<string, string>();
    await performQueuedAction({ action: 'remove', cid: 'c1' }, store, noFlush);
    await performQueuedAction({ action: 'remove', cid: 'c2' }, store, noFlush);
    expect((await store.all()).map((row) => row.clientCaptureId)).toEqual(['c1']);
  });

  it('accepts a form only from a page of its own origin', () => {
    expect(isSameOriginReferrer('https://a.test/capture/share/queued?cid=1', 'https://a.test')).toBe(true);
    expect(isSameOriginReferrer('https://evil.test/', 'https://a.test')).toBe(false);
    expect(isSameOriginReferrer('', 'https://a.test')).toBe(false);
    expect(isSameOriginReferrer('about:client', 'https://a.test')).toBe(false);
  });
});

describe('queued page pending line', () => {
  it('counts the waiting items only beside an item that is itself waiting', () => {
    const line = messages.capture.queued.pending(2);
    expect(renderQueuedPage({ ...model, focus: record(), waiting: 2 })).toContain(line);
    expect(renderQueuedPage({ ...model, focus: record({ state: 'auth_required' }), waiting: 2 })).toContain(line);
    expect(renderQueuedPage({ ...model, focus: record({ state: 'rejected' }), waiting: 2 })).not.toContain(line);
    expect(renderQueuedPage({ ...model, waiting: 2 })).not.toContain(line);
    expect(renderQueuedPage({ ...model, notice: 'unreadable', waiting: 2 })).not.toContain(line);
  });
});
