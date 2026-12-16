import { EXPLICIT_TRIGGER_SOURCE_ID } from '@archlin/platform/contracts';
import type { ContextPanel } from '@archlin/platform/contracts';

export type RelatedPanelMode = 'docked' | 'sheet-right' | 'sheet-bottom';

export const RELATED_PANEL_STORAGE_KEY = 'archlin.relatedPanel';
export const RELATED_REFRESH_DEBOUNCE_MS = 3_000;

export function relatedPanelMode(width: number): RelatedPanelMode {
  if (width >= 1280) return 'docked';
  return width >= 768 ? 'sheet-right' : 'sheet-bottom';
}

// Only the docked column remembers: a sheet covers the page, so it never opens on its own.
export function readRelatedOpen(storage: Storage | null, mode: RelatedPanelMode): boolean {
  if (mode !== 'docked') return false;
  try {
    return storage?.getItem(RELATED_PANEL_STORAGE_KEY) !== '0';
  } catch {
    // A browser that blocks storage keeps the default.
    return true;
  }
}

export function writeRelatedOpen(storage: Storage | null, open: boolean): void {
  try {
    storage?.setItem(RELATED_PANEL_STORAGE_KEY, open ? '1' : '0');
  } catch {
    // The choice then lasts for this page only, which the caller keeps in memory.
  }
}

// A silent banner area must mean nothing matched, not that nothing was checked.
export function rulesUnchecked(state: { status: 'loading' | 'error' } | { status: 'ready'; data: ContextPanel }): boolean {
  return state.status === 'error' || (state.status === 'ready' && state.data.degraded.includes(EXPLICIT_TRIGGER_SOURCE_ID));
}
