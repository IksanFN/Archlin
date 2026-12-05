import type { InboxItemSummary, InboxTab } from '@archlin/platform/contracts';
import { Button } from '@archlin/ui/components/button';
import { cn } from '@archlin/ui/lib/utils';
import { AlarmIcon, PaperclipIcon, TrashIcon } from '@phosphor-icons/react/ssr';
import { Link } from '@tanstack/react-router';
import { messages } from '~/i18n/id';
import { ageLabel, isAging, purgeCountdownDays, snoozedUntilLabel } from '~/lib/inbox-time';
import { SourceIcon } from './source-icon';

const copy = messages.inbox;
// Muted text on a hovered row's overlay is under AA in light mode, so it steps up while hovered or selected.
const MUTED = 'text-fg-muted transition-colors duration-[120ms] group-hover/row:text-fg-secondary';

export interface InboxRowProps {
  item: InboxItemSummary;
  tab: InboxTab;
  selected: boolean;
  leaving: boolean;
  now: Date;
  timeZone: string;
  onRestore(): void;
}

export function InboxRow({ item, tab, selected, leaving, now, timeZone, onRestore }: InboxRowProps) {
  const tone = selected ? 'text-fg-secondary' : MUTED;
  const aging = isAging(item.createdAt, now);
  const preview = item.preview.trim() === '' ? (item.url ?? item.files[0]?.filename ?? '') : item.preview;
  return (
    <li data-leaving={leaving ? 'true' : undefined} className="relative min-w-0 border-b border-line-subtle last:border-b-0">
      <Link
        to="/inbox"
        search={{ tab, item: item.id }}
        aria-current={selected ? 'true' : undefined}
        className={cn(
          'group/row flex min-h-16 min-w-0 flex-col gap-1.5 rounded-lg px-3 py-3 transition-colors duration-[120ms] ease-out',
          selected ? 'bg-surface-raised' : 'fine-hover:bg-overlay',
        )}
      >
        <span className="flex min-w-0 items-center gap-2 font-mono text-micro tracking-[0.04em] uppercase">
          <SourceIcon adapter={item.sourceAdapter} className={cn('shrink-0', tone)} />
          <span className="sr-only">{copy.adapters[item.sourceAdapter]}</span>
          <span className={cn('min-w-0 flex-1 truncate', tone)}>{item.sourceLabel ?? copy.noSource}</span>
          <span data-aging={aging || undefined} className={cn('shrink-0', aging ? 'text-attention' : tone)}>
            {ageLabel(item.createdAt, now)}
          </span>
        </span>
        <span className="line-clamp-2 text-small break-words text-fg">{preview}</span>
        {item.files.length === 0 ? null : (
          <span className={cn('flex items-center gap-1.5 text-micro', tone)}>
            <PaperclipIcon aria-hidden="true" size={14} />
            <span aria-hidden="true">{item.files.length}</span>
            <span className="sr-only">{copy.fileCount(item.files.length)}</span>
          </span>
        )}
        {tab === 'snoozed' && item.snoozedUntil !== null ? (
          <span className={cn('flex items-center gap-1.5 text-micro', tone)}>
            <AlarmIcon aria-hidden="true" size={14} />
            {copy.wakesAt(snoozedUntilLabel(item.snoozedUntil, now, timeZone))}
          </span>
        ) : null}
        {tab === 'discarded' && item.discardedAt !== null ? (
          <span className={cn('flex min-h-8 items-center gap-1.5 pr-24 text-micro', tone)}>
            <TrashIcon aria-hidden="true" size={14} className="shrink-0" />
            {copy.purgeIn(purgeCountdownDays(item.discardedAt, now))}
          </span>
        ) : null}
      </Link>
      {tab === 'discarded' ? (
        <Button variant="ghost" className="absolute right-2 bottom-3 [@media(pointer:coarse)]:bottom-1.5 [@media(pointer:coarse)]:h-11" onClick={onRestore}>
          {copy.restore}
        </Button>
      ) : null}
    </li>
  );
}
