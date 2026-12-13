import {
  CAPTURE_SYNC_TAG,
  FLUSH_SEND_TIMEOUT_MS,
  SHARE_SEND_TIMEOUT_MS,
  flushQueue,
  newQueuedCapture,
  requireSentQueue,
  sendCapture,
  shareCapture,
} from './capture-queue';
import type { FlushReason, QueuedCapture } from './capture-queue';
import { openCaptureStore } from './idb-capture-store';
import {
  QUEUED_PAGE_CSP,
  QUEUED_PATH,
  isSameOriginReferrer,
  performQueuedAction,
  readQueuedAction,
  readQueuedNotice,
  renderQueuedPage,
} from './queued-page';
import { NOTIFICATION_ICON, parsePushPayload, safeTargetUrl } from './push';
import { acceptsShareFrom, readShareForm } from './share-form';
import { SHELL_CACHE, cacheShell, isShellAsset, isShellStylesheet } from './shell-cache';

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
let queueTail: Promise<unknown> = Promise.resolve();

// One queue writer at a time, so two triggers never send an item twice and an edit is not undone by a running flush.
function serialize<T>(task: () => Promise<T>): Promise<T> {
  const next = queueTail.then(task);
  queueTail = next.catch(() => undefined);
  return next;
}

function runFlush(reason: FlushReason): Promise<ReadonlyMap<string, string>> {
  return serialize(async () => {
    const send = (record: QueuedCapture) => sendCapture(record, fetch, FLUSH_SEND_TIMEOUT_MS);
    return (await flushQueue(openCaptureStore(), send, reason, () => Date.now())).saved;
  });
}

const redirectTo = (path: string): Response => Response.redirect(new URL(path, sw.location.origin).href, 303);

async function handleShare(request: Request): Promise<Response> {
  if (!acceptsShareFrom(request.referrer, sw.location.origin)) return redirectTo(`${QUEUED_PATH}?error=foreign`);
  const started = Date.now();
  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return redirectTo('/capture/share/queued?error=unreadable');
  }

  const draft = readShareForm(form);
  const store = openCaptureStore();
  const label = await store.getMeta('lastSourceLabel').catch(() => null);
  const record = newQueuedCapture(draft, crypto.randomUUID(), label, Date.now());
  const send = (queued: QueuedCapture) => sendCapture(queued, fetch, SHARE_SEND_TIMEOUT_MS);
  const result = await shareCapture(store, record, send, () => Date.now());
  if (result.kind === 'saved') {
    return redirectTo(`/capture/share/done?id=${result.inboxItemId}&ms=${Math.max(0, Date.now() - started)}`);
  }
  if (result.kind === 'unsaved') return redirectTo(`${QUEUED_PATH}?error=unsaved`);

  const registration = sw.registration as SyncRegistration;
  await registration.sync?.register(CAPTURE_SYNC_TAG).catch(() => undefined);
  return redirectTo(`/capture/share/queued?cid=${record.clientCaptureId}`);
}

async function showQueuedPage(url: URL): Promise<Response> {
  const store = openCaptureStore();
  const records = await store.all();
  const stylesheet = await store.getMeta('stylesheet');
  const html = renderQueuedPage({
    focus: records.find((record) => record.clientCaptureId === url.searchParams.get('cid')) ?? null,
    waiting: records.filter((record) => record.state !== 'rejected').length,
    notice: readQueuedNotice(url.searchParams.get('error')),
    stylesheet: stylesheet !== null && isShellStylesheet(stylesheet) ? stylesheet : null,
    theme: (await store.getMeta('theme')) === 'light' ? 'light' : 'dark',
  });
  return new Response(html, {
    headers: {
      'content-type': 'text/html; charset=utf-8',
      'content-security-policy': QUEUED_PAGE_CSP,
      'cache-control': 'no-store',
      'referrer-policy': 'same-origin',
    },
  });
}

async function handleQueuedPost(request: Request): Promise<Response> {
  if (!isSameOriginReferrer(request.referrer, sw.location.origin)) return redirectTo(QUEUED_PATH);
  const action = readQueuedAction(await request.formData());
  if (action === null) return redirectTo(QUEUED_PATH);
  const run = () => performQueuedAction(action, openCaptureStore(), () => runFlush('manual'));
  // A retry already runs inside the serialized flush; queueing it again would wait on itself.
  return redirectTo(action.action === 'retry' ? await run() : await serialize(run));
}

async function fromShellCache(request: Request): Promise<Response> {
  return (await caches.match(request, { cacheName: SHELL_CACHE })) ?? fetch(request);
}

async function rememberShell(stylesheet: unknown, theme: unknown): Promise<void> {
  const store = openCaptureStore();
  await store.setMeta('theme', theme === 'light' ? 'light' : 'dark');
  if (typeof stylesheet !== 'string' || !isShellStylesheet(stylesheet)) return;
  await cacheShell(caches, fetch, stylesheet);
  await store.setMeta('stylesheet', stylesheet);
}

async function openTarget(path: string): Promise<void> {
  const url = new URL(path, sw.location.origin).href;
  const [client] = await sw.clients.matchAll({ type: 'window', includeUncontrolled: true });
  if (client) {
    try {
      await (await client.focus()).navigate(url);
      return;
    } catch {
      // A window this worker does not control cannot be navigated, so a new one is opened.
    }
  }
  await sw.clients.openWindow(url);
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
  } else if (url.pathname === QUEUED_PATH) {
    if (request.method === 'GET') event.respondWith(showQueuedPage(url));
    else if (request.method === 'POST') event.respondWith(handleQueuedPost(request));
  } else if (request.method === 'GET' && isShellAsset(url.pathname)) {
    event.respondWith(fromShellCache(request));
  }
});

sw.addEventListener('message', (event) => {
  const data = event.data as { type?: unknown; stylesheet?: unknown; theme?: unknown } | null;
  if (data?.type === 'capture.flush') {
    event.waitUntil(runFlush('app'));
  } else if (data?.type === 'capture.cacheShell') {
    event.waitUntil(rememberShell(data.stylesheet, data.theme));
  }
});

sw.addEventListener('sync', (event) => {
  if (event.tag === CAPTURE_SYNC_TAG) {
    event.waitUntil(runFlush('sync').then(() => requireSentQueue(openCaptureStore())));
  }
});

sw.addEventListener('push', (event) => {
  const { title, body, url, tag } = parsePushPayload(event.data?.text() ?? null);
  event.waitUntil(sw.registration.showNotification(title, { body, tag, icon: NOTIFICATION_ICON, data: { url } }));
});

sw.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const data = event.notification.data as { url?: unknown } | null;
  const url = typeof data?.url === 'string' ? data.url : '/';
  event.waitUntil(openTarget(safeTargetUrl(url, sw.location.origin)));
});
