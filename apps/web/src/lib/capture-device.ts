import { openCaptureStore } from '~/sw/idb-capture-store';

export async function countUnsentCaptures(): Promise<number> {
  if (typeof indexedDB === 'undefined') return 0;
  try {
    return (await openCaptureStore().all()).length;
  } catch {
    // A queue that cannot be read is left alone: sign-out only deletes what it could count and the owner confirmed.
    return 0;
  }
}

export async function clearCaptureQueue(): Promise<void> {
  const store = openCaptureStore();
  await store.clear();
  await store.setMeta('lastSourceLabel', null);
}

export function lastSourceLabel(): Promise<string | null> {
  return openCaptureStore().getMeta('lastSourceLabel');
}

export function rememberSourceLabel(label: string | null): Promise<void> {
  return openCaptureStore().setMeta('lastSourceLabel', label);
}
