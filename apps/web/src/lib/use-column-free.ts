import { DOCK_EXIT_MS } from '@archlin/modules-knowledge/web';
import { useEffect, useState } from 'react';

// True once the side column has been free for a whole exit transition, so two panels never stand beside the page.
export function useColumnFree(taken: boolean): boolean {
  const [freed, setFreed] = useState(!taken);
  if (taken && freed) setFreed(false);
  useEffect(() => {
    if (taken || freed) return undefined;
    const timer = window.setTimeout(() => setFreed(true), DOCK_EXIT_MS);
    return () => window.clearTimeout(timer);
  }, [taken, freed]);
  return freed && !taken;
}
