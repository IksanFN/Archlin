import type { BriefingEntry, InboxItemSummary } from '@archlin/platform/contracts';
import { cn } from '@archlin/ui/lib/utils';
import { ArrowRightIcon, TrayIcon } from '@phosphor-icons/react/ssr';
import { Link } from '@tanstack/react-router';
import { useCallback, useEffect } from 'react';
import { messages } from '~/i18n/id';
import { ageLabel, isAging } from '~/lib/inbox-time';
import { subscribeInboxChanged } from '~/lib/inbox-sync';
import { useAsyncData } from '~/lib/use-async-data';
import { inboxListFn } from '~/server/functions/capture';

const OLDEST_SHOWN = 2;

// The list opens oldest first, so the first page's head is what has waited longest.
export function InboxSummary({ entry }: { entry: BriefingEntry }) {
  const load = useCallback(() => inboxListFn({ data: { tab: 'new', offset: 0, limit: OLDEST_SHOWN } }), []);
  const { state, reload } = useAsyncData(load, { redirectOnSessionLost: false });
  useEffect(() => subscribeInboxChanged(reload), [reload]);

  const now = new Date();
  const aged = state.status === 'ready' ? state.data.items.filter((item) => isAging(item.createdAt, now)) : [];

  return (
    <section aria-label={messages.nav.inbox} className="mt-10 rounded-lg border border-line-subtle px-4 py-3">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <TrayIcon aria-hidden="true" size={18} className={cn('shrink-0', aged.length > 0 ? 'text-attention' : 'text-fg-muted')} />
        <p className="min-w-0 flex-1 basis-48 text-small text-fg-secondary">{entry.reason}</p>
        <Link to="/inbox" className="relative inline-flex touch-hit items-center gap-1.5 rounded-sm text-small font-medium text-fg hover:underline">
          {messages.today.tidy}
          <ArrowRightIcon aria-hidden="true" size={14} />
        </Link>
      </div>
      {aged.length === 0 ? null : (
        <ul className="mt-3">
          {aged.map((item) => (
            <AgedItem key={item.id} item={item} now={now} />
          ))}
        </ul>
      )}
    </section>
  );
}

function AgedItem({ item, now }: { item: InboxItemSummary; now: Date }) {
  // A share can be a link or files with no text of its own.
  const preview = item.preview.trim() === '' ? (item.url ?? item.files[0]?.filename ?? '') : item.preview;
  return (
    <li className="flex items-start gap-3 border-t border-line-subtle py-2.5">
      <p className="capture-text line-clamp-2 min-w-0 flex-1 text-small text-fg-muted">{preview}</p>
      <span className="shrink-0 font-mono text-micro tracking-[0.04em] text-attention uppercase">{ageLabel(item.createdAt, now)}</span>
    </li>
  );
}
