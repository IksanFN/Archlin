import type { InboxBadge } from '@archlin/platform/contracts';
import { useCallback, useEffect } from 'react';
import { subscribeInboxChanged } from './inbox-sync';
import { useAsyncData } from './use-async-data';
import { inboxBadgeFn } from '~/server/functions/capture';

const REFRESH_MS = 60_000;

// Shares arrive from the phone without this tab knowing, so a visible tab asks again every minute.
export function useInboxBadge(): InboxBadge | null {
  const load = useCallback(() => inboxBadgeFn({ data: {} }), []);
  // A background poll must not pull the owner off a screen, such as an editor with unsaved text, to sign in.
  const { state, reload } = useAsyncData(load, { redirectOnSessionLost: false });

  useEffect(() => {
    const refreshIfVisible = () => {
      if (document.visibilityState === 'visible') reload();
    };
    const unsubscribe = subscribeInboxChanged(reload);
    document.addEventListener('visibilitychange', refreshIfVisible);
    const timer = window.setInterval(refreshIfVisible, REFRESH_MS);
    return () => {
      unsubscribe();
      document.removeEventListener('visibilitychange', refreshIfVisible);
      window.clearInterval(timer);
    };
  }, [reload]);

  return state.status === 'ready' ? state.data : null;
}
