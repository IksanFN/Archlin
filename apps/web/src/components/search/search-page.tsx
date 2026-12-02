import type { NoteTypeSummary } from '@archlin/modules-knowledge/shared';
import type { SearchScope, SpaceSummary } from '@archlin/platform/contracts';
import { SEARCH_QUERY_MAX } from '@archlin/platform/contracts';
import { Input } from '@archlin/ui/components/input';
import { InlineStatus } from '@archlin/ui/components/inline-status';
import { SegmentedControl } from '@archlin/ui/components/segmented-control';
import { toast } from '@archlin/ui/components/sonner';
import { CircleNotchIcon, LockSimpleIcon, MagnifyingGlassIcon } from '@phosphor-icons/react/ssr';
import { useNavigate } from '@tanstack/react-router';
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import type { KeyboardEvent } from 'react';
import { messages } from '~/i18n/id';
import { messageForError } from '~/lib/client-errors';
import type { SearchHref } from '~/lib/search-href';
import { SEARCH_PAGE_DEBOUNCE_MS, hasFilters, patchParams, withoutFilters } from '~/lib/search-params';
import type { SearchPageParams } from '~/lib/search-params';
import { clearSearchHistoryFn, recordSearchFn } from '~/server/functions/search';
import { SearchFilters } from './search-filters';
import { SearchResults, openableHits } from './search-results';
import { useSearchResults } from './use-search-results';

const copy = messages.search;
// "Mencari…" under this delay would flash on every keystroke that answers fast.
const SEARCHING_DELAY_MS = 300;

interface SearchPageProps {
  params: SearchPageParams;
  scopes: readonly SearchScope[];
  spaces: readonly SpaceSummary[];
  noteTypes: readonly NoteTypeSummary[];
  onUpdate(update: (prev: SearchPageParams) => SearchPageParams): void;
}

export function SearchPage({ params, scopes, spaces, noteTypes, onUpdate }: SearchPageProps) {
  const navigate = useNavigate();
  const inputId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const [draft, setDraft] = useState(params.q);
  const [clearingHistory, setClearingHistory] = useState(false);
  const [slow, setSlow] = useState(false);
  const debounce = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Queries this screen wrote to the url that the router has not reported back yet. A url value outside the queue came
  // from elsewhere (history, a link), and only then does it replace what the user has typed.
  const pending = useRef<string[]>([]);
  // The query whose top result Enter should open once its results are in.
  const openFor = useRef<string | null>(null);

  const onUnauthorized = useCallback(() => {
    void navigate({ to: '/login' });
  }, [navigate]);
  const { view, loading, retry, loadMore } = useSearchResults(params, onUnauthorized);

  useEffect(() => {
    const index = pending.current.indexOf(params.q);
    if (index >= 0) {
      pending.current.splice(0, index + 1);
      return;
    }
    pending.current = [];
    setDraft(params.q);
  }, [params.q]);

  useEffect(
    () => () => {
      if (debounce.current !== null) clearTimeout(debounce.current);
    },
    [],
  );

  useEffect(() => {
    if (!loading) return;
    const timer = setTimeout(() => setSlow(true), SEARCHING_DELAY_MS);
    return () => {
      clearTimeout(timer);
      setSlow(false);
    };
  }, [loading]);

  const commitQuery = useCallback(
    (q: string) => {
      debounce.current = null;
      pending.current.push(q);
      onUpdate((prev) => patchParams(prev, { q }));
    },
    [onUpdate],
  );

  const openHit = useCallback(
    async (href: SearchHref): Promise<void> => {
      const trimmed = params.q.trim();
      if (trimmed !== '') {
        try {
          await recordSearchFn({ data: { q: trimmed } });
        } catch (error) {
          // History is a convenience: the page must still open when it cannot be written.
          if (import.meta.env.DEV) console.error('recordSearchFn failed', error);
        }
      }
      await navigate(href);
    },
    [navigate, params.q],
  );

  const openPending = useCallback(() => {
    if (openFor.current === null || openFor.current !== params.q || loading || view === null || view.kind !== 'hits') return;
    openFor.current = null;
    const [first] = openableHits(view.items);
    if (first !== undefined) void openHit(first.href);
  }, [loading, openHit, params.q, view]);

  useEffect(() => {
    openPending();
  }, [openPending]);

  function changeQuery(next: string): void {
    setDraft(next);
    openFor.current = null;
    if (debounce.current !== null) clearTimeout(debounce.current);
    debounce.current = setTimeout(() => commitQuery(next), SEARCH_PAGE_DEBOUNCE_MS);
  }

  function handleKeyDown(event: KeyboardEvent<HTMLInputElement>): void {
    if (event.key !== 'Enter' || event.nativeEvent.isComposing) return;
    event.preventDefault();
    if (debounce.current !== null) {
      clearTimeout(debounce.current);
      if (draft !== params.q) commitQuery(draft);
      else debounce.current = null;
    }
    openFor.current = draft;
    openPending();
  }

  function pickHistory(query: string): void {
    setDraft(query);
    if (debounce.current !== null) clearTimeout(debounce.current);
    commitQuery(query);
    inputRef.current?.focus();
  }

  function clearFilters(): void {
    onUpdate(withoutFilters);
    inputRef.current?.focus();
  }

  async function clearHistory(): Promise<void> {
    if (clearingHistory) return;
    setClearingHistory(true);
    try {
      await clearSearchHistoryFn({ data: {} });
      retry();
    } catch (error) {
      const presentation = messageForError(error);
      if (presentation.kind === 'redirect_login') onUnauthorized();
      else if (presentation.kind === 'toast') toast.error(presentation.text);
    } finally {
      setClearingHistory(false);
    }
  }

  const scopeOptions = useMemo(
    () => [{ value: 'all', label: copy.scopeAll }, ...scopes.map((entry) => ({ value: entry.kind, label: entry.label }))],
    [scopes],
  );

  const hitCount = view?.kind === 'hits' ? openableHits(view.items).length : 0;
  const searching = loading && (view === null || slow);
  const degraded = view?.kind === 'hits' && view.degraded.includes('semantic');
  let status = '';
  if (searching) status = copy.searching;
  else if (hitCount > 0) status = copy.resultCount(hitCount);

  return (
    <div className="flex flex-1 flex-col px-4 pt-6 pb-10 nav:px-12 nav:pt-14">
      <div className="mx-auto flex w-full max-w-[760px] flex-1 flex-col gap-5">
        <h1 className="sr-only">{copy.pageHeading}</h1>
        <div role="search" aria-label={copy.inputLabel}>
          <label htmlFor={inputId} className="sr-only">
            {copy.inputLabel}
          </label>
          <Input
            ref={inputRef}
            id={inputId}
            role="searchbox"
            type="text"
            value={draft}
            maxLength={SEARCH_QUERY_MAX}
            autoComplete="off"
            spellCheck={false}
            enterKeyHint="search"
            placeholder={copy.placeholder}
            leadingIcon={<MagnifyingGlassIcon aria-hidden="true" size={20} />}
            className="h-14 pl-4 text-title [&_svg]:size-5"
            inputClassName="text-title placeholder:text-fg-secondary dark:placeholder:text-fg-muted"
            onChange={(event) => changeQuery(event.target.value)}
            onKeyDown={handleKeyDown}
          />
        </div>

        <SegmentedControl
          value={params.scope}
          onValueChange={(scope) => onUpdate((prev) => patchParams(prev, { scope }))}
          options={scopeOptions}
          aria-label={copy.scopeLabel}
          className="w-fit max-w-full"
        />

        <SearchFilters params={params} spaces={spaces} noteTypes={noteTypes} onUpdate={onUpdate} onClear={clearFilters} />

        <div aria-live="polite" className="flex min-h-5 items-center gap-2 text-small text-fg-secondary dark:text-fg-muted">
          {searching ? <CircleNotchIcon aria-hidden="true" size={14} className="shrink-0 animate-spin" /> : null}
          <span>{status}</span>
        </div>

        {degraded ? <InlineStatus variant="info">{copy.degraded}</InlineStatus> : null}

        <SearchResults
          view={view}
          q={params.q}
          filtersActive={hasFilters(params)}
          loadingMore={view?.kind === 'hits' && view.more === 'loading'}
          clearingHistory={clearingHistory}
          onOpen={(href) => void openHit(href)}
          onRetry={retry}
          onLoadMore={loadMore}
          onClearFilters={clearFilters}
          onPickHistory={pickHistory}
          onClearHistory={() => void clearHistory()}
        />
      </div>
      <p className="mx-auto mt-auto flex items-center gap-2 pt-16 text-micro text-fg-secondary dark:text-fg-muted">
        <LockSimpleIcon aria-hidden="true" size={12} className="shrink-0" />
        {copy.privacyFooter}
      </p>
    </div>
  );
}
