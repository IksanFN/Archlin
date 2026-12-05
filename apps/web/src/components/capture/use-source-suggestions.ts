import { useEffect, useState } from 'react';
import { lastSourceLabel } from '~/lib/capture-device';
import { sourceSuggestions } from '~/lib/source-suggestions';
import { captureSourceLabelsFn } from '~/server/functions/capture';

export interface SourceSuggestions {
  suggestions: string[];
  // Undefined until the device store has answered; null when this device never used a label.
  deviceLast: string | null | undefined;
}

export function useSourceSuggestions(): SourceSuggestions {
  const [state, setState] = useState<SourceSuggestions>({ suggestions: [], deviceLast: undefined });

  useEffect(() => {
    let cancelled = false;
    // Suggestions are a convenience: when either source fails the field stays a plain text box.
    void Promise.all([
      lastSourceLabel().catch(() => null),
      captureSourceLabelsFn({ data: {} }).catch((): string[] => []),
    ]).then(([deviceLast, recent]) => {
      if (!cancelled) setState({ suggestions: sourceSuggestions(deviceLast, recent), deviceLast });
    });
    return () => {
      cancelled = true;
    };
  }, []);

  return state;
}
