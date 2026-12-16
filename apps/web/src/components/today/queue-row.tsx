import type { BriefingEntry, BriefingSectionView } from '@archlin/platform/contracts';
import { Button } from '@archlin/ui/components/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@archlin/ui/components/dropdown-menu';
import { cn } from '@archlin/ui/lib/utils';
import { DotsThreeIcon } from '@phosphor-icons/react/ssr';
import { messages } from '~/i18n/id';
import { clickIntent, isOverdue } from '~/lib/briefing-view';
import { EntryLink } from './entry-link';
import type { EntryActionHandler } from './focus-card';

export function QueueRow({
  entry,
  section,
  busy,
  leaving,
  onAct,
}: {
  entry: BriefingEntry;
  section: BriefingSectionView | undefined;
  busy: boolean;
  leaving: boolean;
  onAct: EntryActionHandler;
}) {
  const subject = entry.entity?.title || section?.label || entry.reason;
  return (
    <li data-leaving={leaving ? 'true' : undefined} className="flex items-start gap-3 border-b border-line-subtle py-5">
      {/* The padding, taken back by the margin, is the tap area the title stretches over. */}
      <div className="relative -my-2.5 min-w-0 flex-1 py-2.5">
        <p className="font-mono text-micro tracking-[0.04em] break-words text-fg-muted uppercase">
          {section === undefined ? null : <span>{section.label} · </span>}
          {/* The space is the least urgent of the three, so a phone drops it first. */}
          {entry.entity === null ? null : <span className="hidden nav:inline">{entry.entity.spaceName} · </span>}
          <span className={cn(isOverdue(entry) && 'text-attention')}>{entry.reason}</span>
        </p>
        {entry.alsoReasons.map((also) => (
          <p key={also} className="mt-0.5 font-mono text-micro tracking-[0.04em] break-words text-fg-muted uppercase">
            {also}
          </p>
        ))}
        {entry.entity === null ? null : (
          <>
            <h3 className="mt-1 text-body font-medium text-fg">
              <EntryLink entity={entry.entity} className="line-clamp-2 rounded-sm break-words hover:underline" />
            </h3>
            {entry.entity.summary === null || entry.entity.summary === '' ? null : (
              <p className="mt-1 line-clamp-2 text-small break-words text-fg-muted">{entry.entity.summary}</p>
            )}
          </>
        )}
      </div>
      {entry.actions.length === 0 ? null : (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              variant="icon"
              size="icon-sm"
              disabled={busy}
              aria-label={messages.today.actionsFor(subject)}
              className="shrink-0 bg-transparent hover:bg-overlay"
            >
              <DotsThreeIcon aria-hidden="true" size={18} />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            {entry.actions.map((action) => (
              <DropdownMenuItem
                key={action.id}
                onClick={(event) => {
                  const intent = clickIntent(event.detail);
                  if (intent !== null) onAct(entry, action.id, intent);
                }}
              >
                {action.label}
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      )}
    </li>
  );
}
