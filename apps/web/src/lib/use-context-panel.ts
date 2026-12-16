import { useCallback, useEffect, useRef } from 'react';
import { RELATED_REFRESH_DEBOUNCE_MS } from './related-panel-state';
import { useAsyncData } from './use-async-data';
import { contextPanelFn } from '~/server/functions/context';

// Loaded with the page, then again shortly after each save that changes what relates to it.
export function useContextPanel(entityId: string, revision: string) {
  const load = useCallback(() => contextPanelFn({ data: { entityId } }), [entityId]);
  // The editor may hold unsaved text, so a lost session must not pull the owner away.
  const { state, reload } = useAsyncData(load, { redirectOnSessionLost: false });
  const mounted = useRef(false);

  useEffect(() => {
    if (!mounted.current) {
      mounted.current = true;
      return undefined;
    }
    const timer = window.setTimeout(reload, RELATED_REFRESH_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [revision, reload]);

  return { state, reload };
}
