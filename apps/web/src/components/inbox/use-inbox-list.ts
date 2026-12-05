import { INBOX_OFFSET_MAX, INBOX_PAGE_SIZE } from '@archlin/platform/contracts';
import type { InboxCounts, InboxItemSummary, InboxPage, InboxTab } from '@archlin/platform/contracts';
import { useNavigate } from '@tanstack/react-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import { subscribeInboxChanged } from '~/lib/inbox-sync';
import { createSearchSession } from '~/lib/search-session';
import { redirectIfSessionLost } from '~/lib/session-lost';
import { inboxListFn } from '~/server/functions/capture';

interface Loaded {
  tab: InboxTab;
  items: InboxItemSummary[];
  hasMore: boolean;
}

export type InboxListState = { status: 'loading' } | { status: 'error' } | ({ status: 'ready' } & Loaded);

// Items that moved between two page requests must not appear twice.
function unique(items: readonly InboxItemSummary[]): InboxItemSummary[] {
  return [...new Map(items.map((item) => [item.id, item])).values()];
}

export function useInboxList(tab: InboxTab) {
  const [state, setState] = useState<InboxListState>({ status: 'loading' });
  const [counts, setCounts] = useState<InboxCounts | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [moreFailed, setMoreFailed] = useState(false);
  const pages = useRef(1);
  const session = useRef(createSearchSession<InboxPage>());
  const navigate = useNavigate();

  // A reload reads every page already shown, so an action further down does not throw the reader back to the top.
  const load = useCallback(async () => {
    const seq = session.current.next();
    try {
      const page = await inboxListFn({ data: { tab, offset: 0, limit: pages.current * INBOX_PAGE_SIZE } });
      if (!session.current.accept(seq, page)) return;
      setCounts(page.counts);
      setState({ status: 'ready', tab, items: page.items, hasMore: page.hasMore });
    } catch (error) {
      if (session.current.latest() !== seq) return;
      if (!redirectIfSessionLost(error, (to) => void navigate({ to }))) setState({ status: 'error' });
    }
  }, [tab, navigate]);

  useEffect(() => {
    pages.current = 1;
    setState({ status: 'loading' });
    setMoreFailed(false);
    void load();
  }, [load]);

  useEffect(() => subscribeInboxChanged(() => void load()), [load]);

  const retry = useCallback(() => {
    setState({ status: 'loading' });
    void load();
  }, [load]);

  const loadMore = useCallback(async () => {
    const seq = session.current.next();
    setLoadingMore(true);
    setMoreFailed(false);
    try {
      const next = await inboxListFn({ data: { tab, offset: pages.current * INBOX_PAGE_SIZE } });
      if (!session.current.accept(seq, next)) return;
      pages.current += 1;
      setCounts(next.counts);
      setState((current) =>
        current.status === 'ready' ? { ...current, items: unique([...current.items, ...next.items]), hasMore: next.hasMore } : current,
      );
    } catch (error) {
      if (session.current.latest() !== seq) return;
      if (!redirectIfSessionLost(error, (to) => void navigate({ to }))) setMoreFailed(true);
    } finally {
      setLoadingMore(false);
    }
  }, [tab, navigate]);

  // Takes a row out at once; the reload that follows an action brings the counts and the rest.
  const remove = useCallback((inboxItemId: string) => {
    setState((current) =>
      current.status === 'ready' ? { ...current, items: current.items.filter((item) => item.id !== inboxItemId) } : current,
    );
  }, []);

  // A list still showing another tab counts as loading.
  const shown: InboxListState = state.status === 'ready' && state.tab !== tab ? { status: 'loading' } : state;
  const canLoadMore = shown.status === 'ready' && shown.hasMore && pages.current * INBOX_PAGE_SIZE <= INBOX_OFFSET_MAX;
  return { state: shown, counts, canLoadMore, loadingMore, moreFailed, loadMore, retry, remove };
}
