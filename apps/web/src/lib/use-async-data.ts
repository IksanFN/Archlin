import { useNavigate } from '@tanstack/react-router';
import { useCallback, useEffect, useState } from 'react';
import { redirectIfSessionLost } from './session-lost';

export type AsyncData<T> = { status: 'loading' } | { status: 'error' } | { status: 'ready'; data: T };

// Loads on mount and again on reload(). Failures become a state the screen can show, never a thrown render error,
// so one broken list does not take the whole page down.
export function useAsyncData<T>(
  load: () => Promise<T>,
  { redirectOnSessionLost = true }: { redirectOnSessionLost?: boolean } = {},
): { state: AsyncData<T>; reload: () => void } {
  const [state, setState] = useState<AsyncData<T>>({ status: 'loading' });
  const [attempt, setAttempt] = useState(0);
  const navigate = useNavigate();

  useEffect(() => {
    let cancelled = false;
    load().then(
      (data) => {
        if (!cancelled) setState({ status: 'ready', data });
      },
      (error: unknown) => {
        if (cancelled) return;
        if (redirectOnSessionLost && redirectIfSessionLost(error, (to) => void navigate({ to }))) return;
        setState({ status: 'error' });
      },
    );
    return () => {
      cancelled = true;
    };
    // `attempt` is the retry trigger; `load` is stable per call site.
  }, [load, attempt, redirectOnSessionLost, navigate]);

  const reload = useCallback(() => {
    // Keep a ready list visible so Favorites/Trash do not flash empty on refresh.
    setState((current) => (current.status === 'ready' ? current : { status: 'loading' }));
    setAttempt((current) => current + 1);
  }, []);

  return { state, reload };
}
