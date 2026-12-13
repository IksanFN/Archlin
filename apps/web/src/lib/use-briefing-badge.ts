import type { BriefingBadge } from '@archlin/platform/contracts';
import { useCallback, useEffect } from 'react';
import { subscribeBriefingChanged } from './briefing-sync';
import { subscribeTreeMutation } from './tree-sync';
import { useAsyncData } from './use-async-data';
import { briefingBadgeFn } from '~/server/functions/briefing';

const REFRESH_MS = 300_000;

// What is due changes at midnight and from other devices, so a visible tab asks again now and then.
export function useBriefingBadge(): BriefingBadge | null {
  const load = useCallback(() => briefingBadgeFn({ data: {} }), []);
  // A background poll must not pull the owner off a screen with unsaved text to sign in.
  const { state, reload } = useAsyncData(load, { redirectOnSessionLost: false });

  useEffect(() => {
    const refreshIfVisible = () => {
      if (document.visibilityState === 'visible') reload();
    };
    const unsubscribeBriefing = subscribeBriefingChanged(reload);
    // Trashing or restoring a page changes what is due.
    const unsubscribeTree = subscribeTreeMutation(reload);
    document.addEventListener('visibilitychange', refreshIfVisible);
    const timer = window.setInterval(refreshIfVisible, REFRESH_MS);
    return () => {
      unsubscribeBriefing();
      unsubscribeTree();
      document.removeEventListener('visibilitychange', refreshIfVisible);
      window.clearInterval(timer);
    };
  }, [reload]);

  return state.status === 'ready' ? state.data : null;
}
