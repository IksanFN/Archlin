import type { InboxItemView, SearchHit, SearchResponse } from '@archlin/platform/contracts';
import { Button } from '@archlin/ui/components/button';
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@archlin/ui/components/dialog';
import { InlineStatus } from '@archlin/ui/components/inline-status';
import { Input } from '@archlin/ui/components/input';
import { cn } from '@archlin/ui/lib/utils';
import { MagnifyingGlassIcon } from '@phosphor-icons/react/ssr';
import { useNavigate } from '@tanstack/react-router';
import { useEffect, useId, useRef, useState } from 'react';
import type { FormEvent, KeyboardEvent } from 'react';
import { KindIcon } from '~/components/search/kind-icon';
import { formatPath } from '~/components/search/result-row';
import { messages } from '~/i18n/id';
import { createSearchSession, SPOTLIGHT_DEBOUNCE_MS, SPOTLIGHT_LIMIT } from '~/lib/search-session';
import { redirectIfSessionLost } from '~/lib/session-lost';
import { useReturnFocus } from '~/lib/use-return-focus';
import { searchFn } from '~/server/functions/search';

const copy = messages.inbox.triage;

export interface AppendPickerDialogProps {
  item: InboxItemView | null;
  onClose(): void;
  onPick(item: InboxItemView, hit: SearchHit): void;
}

export function AppendPickerDialog({ item, onClose, onPick }: AppendPickerDialogProps) {
  const focus = useReturnFocus();
  return (
    <Dialog open={item !== null} onOpenChange={(next) => (next ? undefined : onClose())}>
      <DialogContent {...focus}>
        <DialogHeader>
          <DialogTitle>{copy.append}</DialogTitle>
          <DialogDescription>{copy.appendBody}</DialogDescription>
        </DialogHeader>
        {item === null ? null : (
          <Picker
            key={item.id}
            onPick={(hit) => {
              onClose();
              onPick(item, hit);
            }}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}

type Found = { status: 'loading' } | { status: 'error' } | { status: 'ready'; query: string; hits: SearchHit[] };

function Picker({ onPick }: { onPick(hit: SearchHit): void }) {
  const baseId = useId();
  const listId = `${baseId}-results`;
  const [query, setQuery] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [found, setFound] = useState<Found>({ status: 'loading' });
  const [selected, setSelected] = useState(-1);
  const session = useRef(createSearchSession<SearchResponse>());
  const navigate = useNavigate();

  // An empty query lists the recently viewed notes; typing searches, one debounced request at a time.
  useEffect(() => {
    const q = query.trim();
    const seq = session.current.next();
    const timer = window.setTimeout(
      () => {
        searchFn({ data: { q, scope: ['kb.page'], filters: {}, limit: SPOTLIGHT_LIMIT, offset: 0 } }).then(
          (response) => {
            if (!session.current.accept(seq, response)) return;
            const hits = (response.mode === 'empty' ? response.recent : response.items).filter((hit) => hit.kind === 'kb.page');
            setFound({ status: 'ready', query: q, hits });
            // Only a typed search preselects, so Enter on an untouched dialog appends nowhere.
            setSelected(q === '' || hits.length === 0 ? -1 : 0);
          },
          (error: unknown) => {
            if (session.current.latest() !== seq || redirectIfSessionLost(error, (to) => void navigate({ to }))) return;
            setFound({ status: 'error' });
          },
        );
      },
      q === '' ? 0 : SPOTLIGHT_DEBOUNCE_MS,
    );
    return () => window.clearTimeout(timer);
  }, [query, attempt, navigate]);

  const hits = found.status === 'ready' ? found.hits : [];
  // Results for an older query must not be confirmable while the new ones are on their way.
  const current = found.status === 'ready' && found.query === query.trim();
  const picked = current ? hits[selected] : undefined;

  function submit(event: FormEvent): void {
    event.preventDefault();
    if (picked !== undefined) onPick(picked);
  }

  function handleKeyDown(event: KeyboardEvent<HTMLInputElement>): void {
    if ((event.key !== 'ArrowDown' && event.key !== 'ArrowUp') || hits.length === 0) return;
    event.preventDefault();
    const step = event.key === 'ArrowDown' ? 1 : -1;
    setSelected((index) => (index < 0 ? (step > 0 ? 0 : hits.length - 1) : (index + step + hits.length) % hits.length));
  }

  return (
    <form onSubmit={submit} className="grid min-w-0 gap-4">
      <label htmlFor={baseId} className="sr-only">
        {copy.searchLabel}
      </label>
      <Input
        id={baseId}
        autoFocus
        autoComplete="off"
        role="combobox"
        aria-expanded={hits.length > 0}
        aria-controls={listId}
        aria-autocomplete="list"
        aria-activedescendant={selected >= 0 && selected < hits.length ? `${listId}-${selected}` : undefined}
        placeholder={copy.searchPlaceholder}
        leadingIcon={<MagnifyingGlassIcon aria-hidden="true" />}
        className="[@media(pointer:coarse)]:h-11"
        value={query}
        onChange={(event) => setQuery(event.target.value)}
        onKeyDown={handleKeyDown}
      />
      {found.status === 'error' ? (
        <div className="flex flex-col items-start gap-2">
          <InlineStatus variant="danger">{messages.search.failed}</InlineStatus>
          <Button
            variant="outline"
            onClick={() => {
              setFound({ status: 'loading' });
              setAttempt((value) => value + 1);
            }}
          >
            {messages.inbox.retry}
          </Button>
        </div>
      ) : null}
      {found.status === 'loading' ? <p className="py-6 text-center text-small text-fg-secondary">{messages.search.searching}</p> : null}
      {found.status === 'ready' && hits.length === 0 ? (
        <p role="status" className="py-6 text-center text-small text-fg-secondary">
          {found.query === '' ? copy.typeToSearch : copy.noMatch}
        </p>
      ) : null}
      {hits.length > 0 && found.status === 'ready' && found.query === '' ? (
        <p aria-hidden="true" className="font-mono text-micro tracking-[0.04em] text-fg-secondary uppercase">
          {messages.search.recent}
        </p>
      ) : null}
      <ul id={listId} role="listbox" aria-label={copy.resultsLabel} hidden={hits.length === 0} className="flex max-h-64 min-w-0 flex-col gap-0.5 overflow-y-auto">
        {hits.map((hit, index) => (
          <li
            key={hit.entityId}
            id={`${listId}-${index}`}
            role="option"
            aria-selected={index === selected}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => setSelected(index)}
            className={cn(
              'flex min-h-11 min-w-0 cursor-pointer items-start gap-3 rounded-md px-3 py-2',
              index === selected ? 'bg-selected' : 'hover:bg-overlay',
            )}
          >
            <KindIcon kind={hit.kind} className="mt-0.5 shrink-0 text-fg-secondary" />
            <span className="min-w-0 flex-1">
              <span className="block truncate text-small font-medium text-fg">{hit.title === '' ? messages.page.untitled : hit.title}</span>
              <span className="block truncate font-mono text-micro text-fg-secondary">{formatPath(hit)}</span>
            </span>
          </li>
        ))}
      </ul>
      <DialogFooter>
        <DialogClose asChild>
          <Button variant="outline">{messages.common.cancel}</Button>
        </DialogClose>
        <Button type="submit" disabled={picked === undefined}>
          {copy.confirmAppend}
        </Button>
      </DialogFooter>
    </form>
  );
}
