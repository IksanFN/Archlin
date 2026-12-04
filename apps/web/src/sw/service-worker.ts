import {
  CAPTURE_SYNC_TAG,
  FLUSH_SEND_TIMEOUT_MS,
  SHARE_SEND_TIMEOUT_MS,
  flushQueue,
  newQueuedCapture,
  sendCapture,
  settle,
} from './capture-queue';
import type { FlushReason, QueuedCapture } from './capture-queue';
import { openCaptureStore } from './idb-capture-store';
import { readShareForm } from './share-form';

interface SyncManager {
  register(tag: string): Promise<void>;
}

interface SyncEvent extends ExtendableEvent {
  readonly tag: string;
}

interface SyncRegistration extends ServiceWorkerRegistration {
  readonly sync?: SyncManager;
}

declare global {
  interface ServiceWorkerGlobalScopeEventMap {
    sync: SyncEvent;
  }
}

const sw = self as unknown as ServiceWorkerGlobalScope;
let flushing: Promise<void> | null = null;

function runFlush(reason: FlushReason): Promise<void> {
  // Serialize background flushes so two triggers never send the same queued item twice in parallel.
  const next = (flushing ?? Promise.resolve()).then(async () => {
    const store = openCaptureStore();
    await flushQueue(store, (record) => sendCapture(record, fetch, FLUSH_SEND_TIMEOUT_MS), reason, () => Date.now());
  });
  flushing = next.catch(() => undefined);
  return next;
}

const redirectTo = (path: string): Response => Response.redirect(new URL(path, sw.location.origin).href, 303);

async function handleShare(request: Request): Promise<Response> {
  const started = Date.now();
  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return redirectTo('/capture/share/queued?error=unreadable');
  }

  const draft = readShareForm(form);
  const store = openCaptureStore();
  const label = await store.getMeta('lastSourceLabel');
  const record = newQueuedCapture(draft, crypto.randomUUID(), label, Date.now());
  // Store locally before touching the network so an unreachable server or killed app never loses the share (R25).
  await store.put(record);

  const sending: QueuedCapture = { ...record, state: 'sending', updatedAt: Date.now() };
  await store.put(sending);
  const outcome = await sendCapture(sending, fetch, SHARE_SEND_TIMEOUT_MS);
  const settled = settle(sending, outcome, Date.now());
  if (settled.kind === 'delete') {
    await store.delete(record.clientCaptureId);
    return redirectTo(`/capture/share/done?id=${settled.inboxItemId}&ms=${Math.max(0, Date.now() - started)}`);
  }

  await store.put(settled.record);
  const registration = sw.registration as SyncRegistration;
  await registration.sync?.register(CAPTURE_SYNC_TAG).catch(() => undefined);
  return redirectTo(`/capture/share/queued?cid=${record.clientCaptureId}`);
}

sw.addEventListener('install', (event) => {
  event.waitUntil(sw.skipWaiting());
});

sw.addEventListener('activate', (event) => {
  event.waitUntil(sw.clients.claim());
});

sw.addEventListener('fetch', (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (url.origin !== sw.location.origin) return;
  if (request.method === 'POST' && url.pathname === '/capture/share') {
    event.respondWith(handleShare(request));
  }
});

sw.addEventListener('message', (event) => {
  const data = event.data as { type?: unknown } | null;
  if (data !== null && data.type === 'capture.flush') {
    event.waitUntil(runFlush('app'));
  }
});

sw.addEventListener('sync', (event) => {
  if (event.tag === CAPTURE_SYNC_TAG) {
    event.waitUntil(runFlush('sync'));
  }
});
