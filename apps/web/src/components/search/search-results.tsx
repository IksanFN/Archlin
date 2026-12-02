import type { SearchHit } from '@archlin/platform/contracts';
import { Button } from '@archlin/ui/components/button';
import { InlineStatus } from '@archlin/ui/components/inline-status';
import { Kbd } from '@archlin/ui/components/kbd';
import { Skeleton } from '@archlin/ui/components/skeleton';
import { cn } from '@archlin/ui/lib/utils';
import { EmptyState } from '@archlin/ui/shell/empty-state';
import { ClockCounterClockwiseIcon, MagnifyingGlassIcon } from '@phosphor-icons/react/ssr';
import { Link } from '@tanstack/react-router';
import type { MouseEvent } from 'react';
import { messages } from '~/i18n/id';
import { searchHref } from '~/lib/search-href';
import type { SearchHref } from '~/lib/search-href';
import { KindIcon } from './kind-icon';
import { ReasonChips } from './reason-chips';
import { formatPath } from './result-row';
import { SnippetText } from './snippet-text';
import type { SearchView } from './use-search-results';

const copy = messages.search;

// Light mode needs secondary on the raised top card and the page; dark mode keeps muted, as in the spotlight rows.
const MUTED = 'text-fg-secondary dark:text-fg-muted';
const SECTION_HEADING = cn('font-mono text-micro uppercase tracking-[0.04em]', MUTED);
const SKELETON_ROWS = 4;
const COARSE = '[@media(pointer:coarse)]:h-11';

interface OpenableHit {
  hit: SearchHit;
  href: SearchHref;
}

export function openableHits(items: readonly SearchHit[]): OpenableHit[] {
  return items.flatMap((hit) => {
    const href = searchHref(hit);
    return href === null ? [] : [{ hit, href }];
  });
}

interface SearchResultsProps {
  view: SearchView | null;
  q: string;
  filtersActive: boolean;
  loadingMore: boolean;
  clearingHistory: boolean;
  onOpen(href: SearchHref): void;
  onRetry(): void;
  onLoadMore(): void;
  onClearFilters(): void;
  onPickHistory(query: string): void;
  onClearHistory(): void;
}

function isPlainClick(event: MouseEvent): boolean {
  return event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey;
}

function HitRow({
  entry,
  raised,
  enters,
  onOpen,
}: {
  entry: OpenableHit;
  raised: boolean;
  enters: boolean;
  onOpen(href: SearchHref): void;
}) {
  const { hit, href } = entry;
  const title = hit.title === '' ? messages.page.untitled : hit.title;
  return (
    <li
      className={cn(
        'group relative px-6 has-[a:focus-visible]:outline-2 has-[a:focus-visible]:outline-offset-2 has-[a:focus-visible]:outline-focus',
        // A radius on the hairline rows would curl the ends of their bottom border.
        raised ? 'mb-2 rounded-lg bg-surface py-6' : 'border-b border-line-subtle py-5',
        enters && 'enter-item',
      )}
    >
      <article className="flex flex-col gap-2">
        <p className={cn('flex min-w-0 items-center gap-1.5 font-mono text-micro', MUTED)}>
          <KindIcon kind={hit.kind} size={14} className="shrink-0" />
          <span className="truncate">{formatPath(hit)}</span>
        </p>
        <div className="flex items-start justify-between gap-3">
          <h2 className="min-w-0 text-body font-medium text-fg">
            {/* The overlay makes the whole row the target while the title stays the one tab stop. */}
            <Link
              to={href.to}
              params={href.params}
              className="outline-none after:absolute after:inset-0 after:content-[''] group-hover:underline"
              onClick={(event) => {
                if (event.defaultPrevented || !isPlainClick(event)) return;
                event.preventDefault();
                onOpen(href);
              }}
            >
              {title}
            </Link>
          </h2>
          {raised ? (
            <Kbd className="hidden shrink-0 text-fg-secondary sm:inline-flex">
              ↵ {copy.openTop}
            </Kbd>
          ) : null}
        </div>
        {hit.snippet.length > 0 ? (
          <p className="line-clamp-2 text-small text-fg-secondary">
            <SnippetText parts={hit.snippet} />
          </p>
        ) : null}
        <ReasonChips hit={hit} />
      </article>
    </li>
  );
}

function LoadingRows() {
  return (
    <div aria-hidden="true" className="flex flex-col gap-2">
      {Array.from({ length: SKELETON_ROWS }, (_, index) => (
        <Skeleton key={index} className="h-[104px] rounded-lg" />
      ))}
    </div>
  );
}

function EmptyQuery({
  view,
  clearingHistory,
  onPickHistory,
  onClearHistory,
}: {
  view: Extract<SearchView, { kind: 'empty' }>;
  clearingHistory: boolean;
  onPickHistory(query: string): void;
  onClearHistory(): void;
}) {
  const recent = openableHits(view.recent);
  return (
    <div className="flex flex-col gap-8">
      {recent.length > 0 ? (
        <section aria-labelledby="search-recent">
          <h2 id="search-recent" className={cn('mb-2 px-3', SECTION_HEADING)}>
            {copy.recent}
          </h2>
          <ul className="flex flex-col">
            {recent.map(({ hit, href }) => (
              <li key={hit.entityId}>
                <Link
                  to={href.to}
                  params={href.params}
                  className="group/row flex min-h-11 items-center gap-3 rounded-md px-3 py-2 fine-hover:bg-overlay"
                >
                  <KindIcon kind={hit.kind} size={16} className="shrink-0 text-fg-secondary" />
                  <span className="min-w-0 flex-1 truncate text-small font-medium text-fg">
                    {hit.title === '' ? messages.page.untitled : hit.title}
                  </span>
                  <span className="hidden min-w-0 max-w-[45%] shrink-0 truncate font-mono text-micro text-fg-secondary sm:block">
                    {formatPath(hit)}
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      {view.history.length > 0 ? (
        <section aria-labelledby="search-history">
          <div className="mb-2 flex items-center justify-between gap-3 px-3">
            <h2 id="search-history" className={SECTION_HEADING}>
              {copy.history}
            </h2>
            <Button variant="ghost" size="row" className={COARSE} loading={clearingHistory} onClick={onClearHistory}>
              {copy.clearHistory}
            </Button>
          </div>
          <ul className="flex flex-col">
            {view.history.map((entry) => (
              <li key={entry}>
                <button
                  type="button"
                  className="flex min-h-11 w-full items-center gap-3 rounded-md px-3 py-2 text-left text-small text-fg-secondary fine-hover:bg-overlay fine-hover:text-fg"
                  onClick={() => onPickHistory(entry)}
                >
                  <ClockCounterClockwiseIcon aria-hidden="true" size={16} className="shrink-0" />
                  <span className="min-w-0 flex-1 truncate">{entry}</span>
                </button>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </div>
  );
}

export function SearchResults({
  view,
  q,
  filtersActive,
  loadingMore,
  clearingHistory,
  onOpen,
  onRetry,
  onLoadMore,
  onClearFilters,
  onPickHistory,
  onClearHistory,
}: SearchResultsProps) {
  if (view === null) return <LoadingRows />;

  if (view.kind === 'failed') {
    return (
      <div className="flex flex-wrap items-center justify-between gap-3">
        <InlineStatus variant="danger" className="min-w-0 flex-1">
          {copy.pageFailed}
        </InlineStatus>
        <Button variant="outline" size="row" className={COARSE} onClick={onRetry}>
          {copy.retry}
        </Button>
      </div>
    );
  }

  if (view.kind === 'empty') {
    return (
      <EmptyQuery view={view} clearingHistory={clearingHistory} onPickHistory={onPickHistory} onClearHistory={onClearHistory} />
    );
  }

  const entries = openableHits(view.items);
  if (entries.length === 0) {
    const trimmed = q.trim();
    return (
      <EmptyState
        icon={MagnifyingGlassIcon}
        title={trimmed === '' ? copy.noResultsFiltered : copy.noResults(trimmed)}
        body={copy.noResultsBody}
        actions={
          filtersActive ? (
            <Button variant="primary" className={COARSE} onClick={onClearFilters}>
              {copy.filters.clear}
            </Button>
          ) : undefined
        }
      />
    );
  }

  const fresh = view.firstNewIndex === null ? null : new Set(view.items.slice(view.firstNewIndex).map((hit) => hit.entityId));
  return (
    <>
      <ol className="flex flex-col">
        {entries.map((entry, index) => (
          <HitRow
            key={entry.hit.entityId}
            entry={entry}
            raised={index === 0}
            enters={fresh?.has(entry.hit.entityId) === true}
            onOpen={onOpen}
          />
        ))}
      </ol>
      {view.more === 'failed' ? (
        <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
          <InlineStatus variant="danger" className="min-w-0 flex-1">
            {copy.loadMoreFailed}
          </InlineStatus>
          <Button variant="outline" size="row" className={COARSE} onClick={onLoadMore}>
            {copy.retry}
          </Button>
        </div>
      ) : view.canLoadMore ? (
        <div className="mt-4 flex justify-center">
          <Button variant="secondary" className={COARSE} loading={loadingMore} onClick={onLoadMore}>
            {copy.loadMore}
          </Button>
        </div>
      ) : null}
    </>
  );
}
