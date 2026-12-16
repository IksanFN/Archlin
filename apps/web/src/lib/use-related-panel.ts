import { browserStorage } from '@archlin/modules-knowledge/web';
import { useState, useSyncExternalStore } from 'react';
import { readRelatedOpen, relatedPanelMode, writeRelatedOpen } from './related-panel-state';
import type { RelatedPanelMode } from './related-panel-state';

const BREAKPOINTS = ['(min-width: 1280px)', '(min-width: 768px)'];

function subscribeWidth(onChange: () => void): () => void {
  const queries = BREAKPOINTS.map((query) => window.matchMedia(query));
  for (const query of queries) query.addEventListener('change', onChange);
  return () => {
    for (const query of queries) query.removeEventListener('change', onChange);
  };
}

const listeners = new Set<() => void>();
// Fallback for a tab whose storage refuses writes, so the toggle still responds.
let unsaved: boolean | null = null;

function subscribeChoice(onChange: () => void): () => void {
  listeners.add(onChange);
  return () => listeners.delete(onChange);
}

const readChoice = (): boolean => unsaved ?? readRelatedOpen(browserStorage(), 'docked');

function writeChoice(open: boolean): void {
  writeRelatedOpen(browserStorage(), open);
  unsaved = readRelatedOpen(browserStorage(), 'docked') === open ? null : open;
  for (const listener of listeners) listener();
}

export function useRelatedPanel(): { mode: RelatedPanelMode; open: boolean; setOpen(open: boolean): void } {
  const mode = useSyncExternalStore(
    subscribeWidth,
    () => relatedPanelMode(window.innerWidth),
    () => 'docked' as const,
  );
  // Closed on the server, which cannot know the choice; the browser opens it after hydration.
  const remembered = useSyncExternalStore(subscribeChoice, readChoice, () => false);
  const [sheetOpen, setSheetOpen] = useState(false);
  return {
    mode,
    open: mode === 'docked' ? remembered : sheetOpen,
    setOpen: mode === 'docked' ? writeChoice : setSheetOpen,
  };
}
