import { openCaptureStore } from '~/sw/idb-capture-store';
import { dropQuickNoteDraft } from './quick-note-draft';

const LAST_SPACE_KEY = 'archlin.capture.lastSpace';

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
  await openCaptureStore().clear();
}

// What this device remembers about past captures; none of it may outlive the session that made it.
export async function forgetCaptureTraces(): Promise<void> {
  dropQuickNoteDraft();
  try {
    window.localStorage.removeItem(LAST_SPACE_KEY);
  } catch {
    // Storage that refuses access holds nothing to forget.
  }
  if (typeof indexedDB !== 'undefined') await openCaptureStore().setMeta('lastSourceLabel', null).catch(() => undefined);
}

export function lastSourceLabel(): Promise<string | null> {
  return openCaptureStore().getMeta('lastSourceLabel');
}

export function rememberSourceLabel(label: string | null): Promise<void> {
  return openCaptureStore().setMeta('lastSourceLabel', label);
}

export function readLastSpace(): string | null {
  try {
    return window.localStorage.getItem(LAST_SPACE_KEY);
  } catch {
    return null;
  }
}

export function rememberLastSpace(id: string): void {
  try {
    window.localStorage.setItem(LAST_SPACE_KEY, id);
  } catch {
    // Only the next default is lost when storage refuses writes.
  }
}
