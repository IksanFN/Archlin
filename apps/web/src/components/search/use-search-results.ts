import type { SearchHit, SearchResponse, SearchStrategyId } from '@archlin/platform/contracts';
import { useCallback, useEffect, useRef, useState } from 'react';
import { messageForError } from '~/lib/client-errors';
import { appendHits, nextOffset } from '~/lib/search-paging';
import { toSearchInput } from '~/lib/search-params';
import type { SearchPageParams } from '~/lib/search-params';
import { createSearchSession } from '~/lib/search-session';
import { searchFn } from '~/server/functions/search';

export type MoreState = 'idle' | 'loading' | 'failed';

export type SearchView =
  | { kind: 'failed' }
  | { kind: 'empty'; recent: SearchHit[]; history: string[] }
  | {
      kind: 'hits';
      items: SearchHit[];
      degraded: SearchStrategyId[];
      canLoadMore: boolean;
      // Rows from here on arrived through "load more" and enter with motion; the first page never does.
      firstNewIndex: number | null;
      more: MoreState;
    };

interface Settled {
  key: string;
  pages: number;
  hasMore: boolean;
  view: SearchView;
}

function settle(key: string, response: SearchResponse): Settled {
  if (response.mode === 'empty') {
    return { key, pages: 1, hasMore: false, view: { kind: 'empty', recent: response.recent, history: response.history } };
  }
  return {
    key,
    pages: 1,
    hasMore: response.hasMore,
    view: {
      kind: 'hits',
      items: response.items,
      degraded: response.degraded,
      canLoadMore: nextOffset(1, response.hasMore) !== null,
      firstNewIndex: null,
      more: 'idle',
    },
  };
}

export interface SearchResults {
  // Null until the first answer for this screen: the page shows its loading skeleton.
  view: SearchView | null;
  loading: boolean;
  retry(): void;
  loadMore(): void;
}

export function useSearchResults(params: SearchPageParams, onUnauthorized: () => void): SearchResults {
  const sessionRef = useRef(createSearchSession<SearchResponse>());
  const [attempt, setAttempt] = useState(0);
  const [settled, setSettled] = useState<Settled | null>(null);
  const key = JSON.stringify([params, attempt]);

  useEffect(() => {
    const session = sessionRef.current;
    const seq = session.next();
    searchFn({ data: toSearchInput(params, 0) }).then(
      (response) => {
        if (session.accept(seq, response)) setSettled(settle(key, response));
      },
      (error: unknown) => {
        if (session.latest() !== seq) return;
        if (messageForError(error).kind === 'redirect_login') {
          onUnauthorized();
          return;
        }
        setSettled({ key, pages: 0, hasMore: false, view: { kind: 'failed' } });
      },
    );
    return () => {
      session.next();
    };
  }, [key, onUnauthorized, params]);

  const loading = settled === null || settled.key !== key;
  // A failure is about the previous request, so while the next one runs the skeleton is more honest than the old error.
  const view = settled === null || (loading && settled.view.kind === 'failed') ? null : settled.view;

  const retry = useCallback(() => setAttempt((current) => current + 1), []);

  const setMore = useCallback((startKey: string, more: MoreState) => {
    setSettled((current) =>
      current !== null && current.key === startKey && current.view.kind === 'hits'
        ? { ...current, view: { ...current.view, more } }
        : current,
    );
  }, []);

  const loadMore = useCallback(() => {
    if (settled === null || loading || settled.view.kind !== 'hits' || settled.view.more === 'loading') return;
    const offset = nextOffset(settled.pages, settled.hasMore);
    if (offset === null) return;
    const session = sessionRef.current;
    const seq = session.next();
    const startKey = settled.key;
    setMore(startKey, 'loading');
    searchFn({ data: toSearchInput(params, offset) }).then(
      (response) => {
        if (!session.accept(seq, response)) return;
        if (response.mode === 'empty') {
          setMore(startKey, 'failed');
          return;
        }
        setSettled((current) => {
          if (current === null || current.key !== startKey || current.view.kind !== 'hits') return current;
          const merged = appendHits(current.view.items, response.items);
          const pages = current.pages + 1;
          return {
            ...current,
            pages,
            hasMore: response.hasMore,
            view: {
              kind: 'hits',
              items: merged.items,
              degraded: response.degraded,
              canLoadMore: nextOffset(pages, response.hasMore) !== null,
              firstNewIndex: merged.firstNewIndex,
              more: 'idle',
            },
          };
        });
      },
      (error: unknown) => {
        if (session.latest() !== seq) return;
        if (messageForError(error).kind === 'redirect_login') {
          onUnauthorized();
          return;
        }
        setMore(startKey, 'failed');
      },
    );
  }, [loading, onUnauthorized, params, setMore, settled]);

  return { view, loading, retry, loadMore };
}
