import type { SearchHit } from '@archlin/platform/contracts';
import { cn } from '@archlin/ui/lib/utils';
import { messages } from '~/i18n/id';
import { KindIcon } from './kind-icon';
import { SnippetText } from './snippet-text';

// Muted text fails AA on the light raised surface and on hovered/selected fills, so light mode and active rows use secondary.
const SECONDARY_TEXT = 'text-fg-secondary dark:text-fg-muted dark:group-hover/row:text-fg-secondary';

interface ResultRowProps {
  id: string;
  hit: SearchHit;
  selected: boolean;
  showSnippet?: boolean;
  onSelect: () => void;
  onHover: () => void;
}

export function formatPath(hit: SearchHit): string {
  const parts = [hit.spaceName, ...hit.breadcrumbs.map((crumb) => (crumb.title === '' ? messages.page.untitled : crumb.title))];
  return parts.join(' › ');
}

export function ResultRow({ id, hit, selected, showSnippet = true, onSelect, onHover }: ResultRowProps) {
  const title = hit.title === '' ? messages.page.untitled : hit.title;
  const path = formatPath(hit);
  const hasSnippet = showSnippet && hit.snippet.length > 0;
  const metaTone = selected ? 'text-fg-secondary' : SECONDARY_TEXT;

  return (
    <div
      id={id}
      role="option"
      aria-selected={selected}
      className={cn(
        'group/row flex cursor-pointer items-start gap-3 rounded-md px-3 py-2.5 text-left',
        hasSnippet ? 'min-h-14' : 'min-h-10 items-center py-2',
        selected ? 'bg-selected' : 'fine-hover:bg-overlay',
      )}
      onMouseDown={(event) => event.preventDefault()}
      onMouseEnter={onHover}
      onClick={onSelect}
    >
      <KindIcon
        kind={hit.kind}
        size={16}
        className={cn('shrink-0', hasSnippet && 'mt-0.5', selected ? 'text-fg' : 'text-fg-muted group-hover/row:text-fg')}
      />
      <div className="min-w-0 flex-1">
        <div className="flex flex-col gap-0.5 sm:flex-row sm:items-baseline sm:justify-between sm:gap-3">
          <span className="truncate text-small font-medium text-fg">{title}</span>
          <span className={cn('truncate font-mono text-micro sm:shrink-0 sm:max-w-[45%]', metaTone)}>{path}</span>
        </div>
        {hasSnippet ? (
          <SnippetText parts={hit.snippet} className={cn('mt-0.5 block truncate text-micro', metaTone)} />
        ) : null}
      </div>
    </div>
  );
}
