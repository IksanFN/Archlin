import { PanelFrame, PanelHeader } from '@archlin/modules-knowledge/web';
import type { ContextEntry, ContextPanel } from '@archlin/platform/contracts';
import { Button } from '@archlin/ui/components/button';
import { InlineStatus } from '@archlin/ui/components/inline-status';
import { Skeleton } from '@archlin/ui/components/skeleton';
import { LinkSimpleIcon } from '@phosphor-icons/react/ssr';
import { Link } from '@tanstack/react-router';
import type { RefObject } from 'react';
import { KindIcon } from '~/components/search/kind-icon';
import { messages } from '~/i18n/id';
import type { RelatedPanelMode } from '~/lib/related-panel-state';

const copy = messages.context;

export type ContextState = { status: 'loading' } | { status: 'ready'; data: ContextPanel } | { status: 'error' };

export function RelatedToggle({
  count,
  open,
  buttonRef,
  onToggle,
}: {
  count: number;
  open: boolean;
  buttonRef: RefObject<HTMLButtonElement | null>;
  onToggle(): void;
}) {
  return (
    <Button
      ref={buttonRef}
      variant="ghost"
      aria-pressed={open}
      onClick={onToggle}
      className="gap-1.5 px-2.5 aria-pressed:bg-selected aria-pressed:text-fg pointer-coarse:h-11 pointer-coarse:min-w-11"
    >
      <LinkSimpleIcon aria-hidden="true" size={18} />
      {/* The number alone fits a phone; the word stays in the name. */}
      <span className="max-sm:sr-only">
        {copy.title}
        {count > 0 ? ' · ' : ''}
      </span>
      {count > 0 ? <span>{count}</span> : null}
    </Button>
  );
}

export function RelatedPanel({
  mode,
  open,
  onOpenChange,
  state,
  onRetry,
  returnFocus,
}: {
  mode: RelatedPanelMode;
  open: boolean;
  onOpenChange(open: boolean): void;
  state: ContextState;
  onRetry(): void;
  returnFocus: RefObject<HTMLElement | null>;
}) {
  return (
    <PanelFrame
      layout={mode === 'docked' ? 'docked' : 'sheet'}
      sheetSide={mode === 'sheet-bottom' ? 'bottom' : 'right'}
      persistent={mode === 'docked'}
      open={open}
      onOpenChange={onOpenChange}
      title={copy.title}
      returnFocus={returnFocus}
    >
      <PanelHeader title={copy.title} action={null} closeLabel={copy.close} onClose={() => onOpenChange(false)} />
      <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-4">
        <RelatedBody state={state} onRetry={onRetry} />
      </div>
    </PanelFrame>
  );
}

function RelatedBody({ state, onRetry }: { state: ContextState; onRetry(): void }) {
  if (state.status === 'loading') {
    return (
      <div aria-busy="true" className="flex flex-col gap-5 pt-4">
        {[0, 1, 2, 3].map((row) => (
          <div key={row} className="flex items-center gap-3">
            <Skeleton className="size-4" />
            <Skeleton className="h-3 flex-1" />
            <Skeleton className="h-3 w-10" />
          </div>
        ))}
      </div>
    );
  }
  if (state.status === 'error') {
    return (
      <div className="flex flex-col items-start gap-2 pt-4">
        <InlineStatus variant="danger">{copy.failed}</InlineStatus>
        <Button variant="outline" onClick={onRetry}>
          {messages.common.retry}
        </Button>
      </div>
    );
  }
  const { related, degraded } = state.data;
  return (
    <>
      {degraded.length === 0 ? null : (
        <InlineStatus variant="info" className="mt-3">
          {copy.partial}
        </InlineStatus>
      )}
      {related.length === 0 ? (
        <p className="pt-4 text-small text-fg-muted">{copy.empty}</p>
      ) : (
        <ul>
          {related.map((entry) => (
            <RelatedRow key={entry.entity.id} entry={entry} />
          ))}
        </ul>
      )}
    </>
  );
}

function RelatedRow({ entry }: { entry: ContextEntry }) {
  const { entity } = entry;
  return (
    <li className="relative flex gap-3 border-b border-line-subtle py-3.5 last:border-b-0">
      <KindIcon kind={entity.kind} className="mt-0.5 shrink-0 text-fg-muted" />
      <div className="min-w-0 flex-1">
        <Link
          to="/s/$spaceSlug/p/$entityId"
          params={{ spaceSlug: entity.spaceSlug, entityId: entity.id }}
          className="line-clamp-2 touch-stretch rounded-sm text-small font-medium break-words text-fg hover:underline"
        >
          {entity.title === '' ? messages.page.untitled : entity.title}
        </Link>
        <p className="mt-1 font-mono text-micro tracking-[0.04em] break-words text-fg-muted">{entry.reasons.join(' · ')}</p>
        {entry.message === null ? null : <p className="mt-1 text-micro break-words text-fg-secondary">{entry.message}</p>}
        {entity.summary === null || entity.summary === '' ? null : (
          <p className="mt-1 line-clamp-2 text-micro break-words text-fg-muted">{entity.summary}</p>
        )}
      </div>
    </li>
  );
}
