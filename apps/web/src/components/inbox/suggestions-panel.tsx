import type { CaptureSuggestions, ContextEntry, SearchHit } from '@archlin/platform/contracts';
import { Button } from '@archlin/ui/components/button';
import { InlineStatus } from '@archlin/ui/components/inline-status';
import { Skeleton } from '@archlin/ui/components/skeleton';
import { cn } from '@archlin/ui/lib/utils';
import { CloudSlashIcon } from '@phosphor-icons/react/ssr';
import { useCallback, useId } from 'react';
import { KindIcon } from '~/components/search/kind-icon';
import { formatPath } from '~/components/search/result-row';
import { SnippetText } from '~/components/search/snippet-text';
import { messages } from '~/i18n/id';
import { useAsyncData } from '~/lib/use-async-data';
import { captureSuggestionsFn } from '~/server/functions/capture';

const copy = messages.inbox.suggestions;

export interface SuggestionsPanelProps {
  inboxItemId: string;
  busy: boolean;
  // Pages whose own rules match the captured text.
  ruleMatches: readonly ContextEntry[];
  onAppend(target: Pick<SearchHit, 'entityId'>): void;
}

export function SuggestionsPanel({ inboxItemId, busy, ruleMatches, onAppend }: SuggestionsPanelProps) {
  const load = useCallback(() => captureSuggestionsFn({ data: { inboxItemId } }), [inboxItemId]);
  const { state, reload } = useAsyncData<CaptureSuggestions>(load);

  return (
    // Named directly: Firefox crashes under axe on a section labelled by its own heading.
    <section aria-label={copy.title} className="flex min-w-0 flex-col gap-3 border-t border-line-subtle pt-5">
      {ruleMatches.length === 0 ? null : (
        <ul className="flex min-w-0 flex-col gap-1">
          {ruleMatches.map((entry) => (
            <RuleMatch key={entry.entity.id} entry={entry} busy={busy} onAppend={onAppend} />
          ))}
        </ul>
      )}
      <h3 className="text-small font-medium text-fg">
        {copy.title}
      </h3>
      {state.status === 'loading' ? (
        <div aria-busy="true" className="flex flex-col gap-2">
          <Skeleton className="h-14" />
          <Skeleton className="h-14" />
        </div>
      ) : state.status === 'error' ? (
        <div className="flex flex-col items-start gap-2">
          <InlineStatus variant="danger">{copy.failed}</InlineStatus>
          <Button variant="outline" onClick={reload}>
            {messages.inbox.retry}
          </Button>
        </div>
      ) : (
        <SuggestionList suggestions={state.data} busy={busy} onAppend={onAppend} />
      )}
    </section>
  );
}

function RuleMatch({ entry, busy, onAppend }: { entry: ContextEntry; busy: boolean; onAppend(target: Pick<SearchHit, 'entityId'>): void }) {
  const titleId = useId();
  const { entity } = entry;
  return (
    <li className="flex min-w-0 flex-col gap-3 border-b border-line-subtle px-3 py-3 sm:flex-row sm:items-center">
      <div className="flex min-w-0 flex-1 items-start gap-3">
        <KindIcon kind={entity.kind} className="mt-0.5 shrink-0 text-fg-secondary" />
        <div className="min-w-0 flex-1">
          <p id={titleId} className="truncate text-small font-medium text-fg">
            {entity.title === '' ? messages.page.untitled : entity.title}
          </p>
          <p className="font-mono text-micro break-words text-fg-secondary">{entry.reasons.join(' · ')}</p>
          {entry.message === null ? null : <p className="text-micro break-words text-fg-secondary">{entry.message}</p>}
        </div>
      </div>
      {/* Captured text can only be appended to a note. */}
      {entity.kind === 'kb.page' ? (
        <Button
          variant="outline"
          disabled={busy}
          aria-describedby={titleId}
          className="self-start sm:self-center max-sm:w-full"
          onClick={() => onAppend({ entityId: entity.id })}
        >
          {copy.append}
        </Button>
      ) : null}
    </li>
  );
}

function SuggestionList({ suggestions, busy, onAppend }: { suggestions: CaptureSuggestions; busy: boolean; onAppend(hit: SearchHit): void }) {
  const { related, possibleDuplicate, degraded } = suggestions;
  return (
    <>
      {degraded.includes('semantic') ? (
        <p className="flex items-center gap-2 text-micro text-fg-secondary">
          <CloudSlashIcon aria-hidden="true" size={16} className="shrink-0" />
          {copy.degraded}
        </p>
      ) : null}
      {related.length === 0 ? (
        <p className="text-small text-fg-muted">{copy.empty}</p>
      ) : (
        <ul className="flex min-w-0 flex-col gap-1">
          {related.map((hit) => (
            <Suggestion key={hit.entityId} hit={hit} duplicate={hit.entityId === possibleDuplicate?.entityId} busy={busy} onAppend={onAppend} />
          ))}
        </ul>
      )}
    </>
  );
}

function Suggestion({ hit, duplicate, busy, onAppend }: { hit: SearchHit; duplicate: boolean; busy: boolean; onAppend(hit: SearchHit): void }) {
  const titleId = useId();
  const title = hit.title === '' ? messages.page.untitled : hit.title;
  return (
    <li
      data-duplicate={duplicate || undefined}
      className={cn(
        'flex min-w-0 flex-col gap-3 rounded-md px-3 py-3 sm:flex-row sm:items-center',
        duplicate ? 'bg-attention-soft' : 'border-b border-line-subtle last:border-b-0',
      )}
    >
      <div className="flex min-w-0 flex-1 items-start gap-3">
        <KindIcon kind={hit.kind} className="mt-0.5 shrink-0 text-fg-secondary" />
        <div className="min-w-0 flex-1">
          {duplicate ? <p className="font-mono text-micro tracking-[0.04em] text-attention uppercase">{copy.duplicate}</p> : null}
          <p id={titleId} className="truncate text-small font-medium text-fg">
            {title}
          </p>
          <p className="truncate font-mono text-micro text-fg-secondary">{formatPath(hit)}</p>
          {hit.snippet.length === 0 ? null : <SnippetText parts={hit.snippet} className="block truncate text-micro text-fg-secondary" />}
        </div>
      </div>
      <Button
        variant="outline"
        disabled={busy}
        aria-describedby={titleId}
        className="self-start sm:self-center max-sm:w-full"
        onClick={() => onAppend(hit)}
      >
        {copy.append}
      </Button>
    </li>
  );
}
