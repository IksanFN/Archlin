export const CAPTURE_DB_NAME = 'archlin-capture';
export const CAPTURE_DB_VERSION = 1;
export const SHARE_SEND_TIMEOUT_MS = 8_000;
export const FLUSH_SEND_TIMEOUT_MS = 30_000;
export const STALE_SENDING_MS = 60_000;
export const CAPTURE_SYNC_TAG = 'capture-queue';

export type QueueState = 'queued' | 'sending' | 'auth_required' | 'rejected';
export type FlushReason = 'share' | 'sync' | 'app' | 'manual';
export type MetaKey = 'lastSourceLabel' | 'stylesheet' | 'theme';

export interface ShareDraft {
  title: string;
  text: string;
  url: string;
  files: File[];
}

export interface QueuedFile {
  name: string;
  type: string;
  blob: Blob;
}

export interface QueuedCapture {
  clientCaptureId: string;
  createdAt: number;
  updatedAt: number;
  title: string;
  text: string;
  url: string;
  sourceLabel: string | null;
  // Set once the owner changes the label on the device; the default it started with never overrides the server's.
  sourceEdited?: boolean;
  files: QueuedFile[];
  state: QueueState;
  attempts: number;
  rejection: string | null;
}

export interface CaptureStore {
  put(record: QueuedCapture): Promise<void>;
  get(clientCaptureId: string): Promise<QueuedCapture | undefined>;
  all(): Promise<QueuedCapture[]>;
  delete(clientCaptureId: string): Promise<void>;
  clear(): Promise<void>;
  getMeta(key: MetaKey): Promise<string | null>;
  setMeta(key: MetaKey, value: string | null): Promise<void>;
}

export type SendOutcome =
  | { kind: 'saved'; inboxItemId: string }
  | { kind: 'auth' }
  | { kind: 'rejected'; code: string }
  | { kind: 'retry' };

export function newQueuedCapture(
  draft: ShareDraft,
  clientCaptureId: string,
  sourceLabel: string | null,
  now: number,
): QueuedCapture {
  return {
    clientCaptureId,
    createdAt: now,
    updatedAt: now,
    title: draft.title,
    text: draft.text,
    url: draft.url,
    sourceLabel,
    files: draft.files.map((file) => ({ name: file.name, type: file.type, blob: file })),
    state: 'queued',
    attempts: 0,
    rejection: null,
  };
}

async function readJsonSafely(response: Response): Promise<Record<string, unknown> | null> {
  try {
    const parsed: unknown = await response.json();
    return typeof parsed === 'object' && parsed !== null ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

export async function outcomeOf(response: Response): Promise<SendOutcome> {
  if (response.status === 200 || response.status === 201) {
    const body = await readJsonSafely(response);
    if (body !== null && typeof body.id === 'string' && body.id !== '') {
      return { kind: 'saved', inboxItemId: body.id };
    }
    return { kind: 'retry' };
  }
  if (response.status === 401 || response.status === 403) return { kind: 'auth' };
  if (response.status === 408 || response.status === 429 || response.status >= 500 || response.status < 400) {
    return { kind: 'retry' };
  }
  const body = await readJsonSafely(response);
  const error = body?.error;
  const code =
    typeof error === 'object' && error !== null && 'code' in error && typeof error.code === 'string' && error.code !== ''
      ? error.code
      : 'rejected';
  return { kind: 'rejected', code };
}

export function settle(
  record: QueuedCapture,
  outcome: SendOutcome,
  now: number,
): { kind: 'delete'; inboxItemId: string } | { kind: 'keep'; record: QueuedCapture } {
  switch (outcome.kind) {
    case 'saved':
      return { kind: 'delete', inboxItemId: outcome.inboxItemId };
    case 'auth':
      return { kind: 'keep', record: { ...record, state: 'auth_required', updatedAt: now } };
    case 'rejected':
      return { kind: 'keep', record: { ...record, state: 'rejected', rejection: outcome.code, updatedAt: now } };
    case 'retry':
      return { kind: 'keep', record: { ...record, state: 'queued', attempts: record.attempts + 1, updatedAt: now } };
  }
}

export function isDue(record: QueuedCapture, now: number, reason: FlushReason): boolean {
  switch (record.state) {
    case 'queued':
      return true;
    case 'sending':
      return now - record.updatedAt > STALE_SENDING_MS;
    case 'auth_required':
      return reason === 'app' || reason === 'manual';
    case 'rejected':
      return false;
  }
}

export async function sendCapture(
  record: QueuedCapture,
  fetcher: typeof fetch,
  timeoutMs: number,
): Promise<SendOutcome> {
  const body = new FormData();
  body.set('clientCaptureId', record.clientCaptureId);
  body.set('title', record.title);
  body.set('text', record.text);
  body.set('url', record.url);
  body.set('sourceLabel', record.sourceLabel ?? '');
  if (record.sourceEdited === true) body.set('sourceEdited', '1');
  for (const file of record.files) body.append('files', file.blob, file.name);

  try {
    const response = await fetcher('/capture/share', {
      method: 'POST',
      body,
      credentials: 'same-origin',
      redirect: 'manual',
      signal: AbortSignal.timeout(timeoutMs),
    });
    return await outcomeOf(response);
  } catch {
    return { kind: 'retry' };
  }
}

export type ShareResult = { kind: 'saved'; inboxItemId: string } | { kind: 'kept' } | { kind: 'unsaved' };

// Stored before the send so a killed app keeps the share; a store that refuses the write (full, broken) must not stop the send.
export async function shareCapture(
  store: CaptureStore,
  record: QueuedCapture,
  send: (record: QueuedCapture) => Promise<SendOutcome>,
  now: () => number,
): Promise<ShareResult> {
  const sending: QueuedCapture = { ...record, state: 'sending', updatedAt: now() };
  const kept = await store.put(sending).then(
    () => true,
    () => false,
  );
  const settled = settle(sending, await send(sending), now());
  if (settled.kind === 'delete') {
    // A record left behind is resent later and answered with the same item.
    if (kept) await store.delete(record.clientCaptureId).catch(() => undefined);
    return { kind: 'saved', inboxItemId: settled.inboxItemId };
  }
  if (!kept) return { kind: 'unsaved' };
  // A record that stays in 'sending' is picked up again once it goes stale.
  await store.put(settled.record).catch(() => undefined);
  return { kind: 'kept' };
}

export async function flushQueue(
  store: CaptureStore,
  send: (record: QueuedCapture) => Promise<SendOutcome>,
  reason: FlushReason,
  now: () => number,
): Promise<{ saved: ReadonlyMap<string, string>; remaining: number }> {
  const records = [...(await store.all())].sort(
    (a, b) => a.createdAt - b.createdAt || a.clientCaptureId.localeCompare(b.clientCaptureId),
  );
  const saved = new Map<string, string>();
  let remaining = 0;

  for (const listed of records) {
    // Sign-out may clear the queue while a flush runs; a record that is gone must stay gone.
    const record = await store.get(listed.clientCaptureId);
    if (record === undefined) continue;
    if (!isDue(record, now(), reason)) {
      remaining += 1;
      continue;
    }
    const sending: QueuedCapture = { ...record, state: 'sending', updatedAt: now() };
    await store.put(sending);
    const outcome = await send(sending);
    const settled = settle(sending, outcome, now());
    if (settled.kind === 'delete') {
      await store.delete(record.clientCaptureId);
      saved.set(record.clientCaptureId, settled.inboxItemId);
    } else if ((await store.get(record.clientCaptureId)) !== undefined) {
      await store.put(settled.record);
      remaining += 1;
    }
  }
  return { saved, remaining };
}

// A sync that resolves is never fired again, so one that leaves work behind has to fail.
export async function requireSentQueue(store: CaptureStore): Promise<void> {
  const unsent = (await store.all()).some((record) => record.state === 'queued' || record.state === 'sending');
  if (unsent) throw new Error('Captures are still waiting to be sent');
}
