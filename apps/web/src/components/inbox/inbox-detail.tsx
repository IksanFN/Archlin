import { visibleText } from '@archlin/platform/contracts';
import type { ContextPanel, InboxItemView, InboxTab, SearchHit } from '@archlin/platform/contracts';
import { Button } from '@archlin/ui/components/button';
import { InlineStatus } from '@archlin/ui/components/inline-status';
import { Skeleton } from '@archlin/ui/components/skeleton';
import { toast } from '@archlin/ui/components/sonner';
import { cn } from '@archlin/ui/lib/utils';
import { ArrowLeftIcon } from '@phosphor-icons/react/ssr';
import { Link, useNavigate } from '@tanstack/react-router';
import { useCallback, useEffect, useId, useState } from 'react';
import type { FormEvent, ReactNode } from 'react';
import { SourceField } from '~/components/capture/source-field';
import { ContextWarnings, WarningsUnavailable } from '~/components/context/context-warnings';
import { useSourceSuggestions } from '~/components/capture/use-source-suggestions';
import { messages } from '~/i18n/id';
import { messageForError } from '~/lib/client-errors';
import { ageLabel, firstMessageMeta, formatSentDateTime, isAging, messageBody, purgeCountdownDays, snoozedUntilLabel } from '~/lib/inbox-time';
import { notifyInboxChanged } from '~/lib/inbox-sync';
import { rulesUnchecked } from '~/lib/related-panel-state';
import { redirectIfSessionLost } from '~/lib/session-lost';
import { useAsyncData } from '~/lib/use-async-data';
import { AppError } from '~/server/errors';
import { inboxItemFn, updateCaptureSourceFn } from '~/server/functions/capture';
import { inboxContextFn } from '~/server/functions/context';
import { CaptureLink } from './capture-link';
import { InboxFileList } from './inbox-file-list';
import { ItemActions } from './item-actions';
import type { SnoozeChoice } from './snooze-menu';
import { SourceIcon } from './source-icon';
import { SuggestionsPanel } from './suggestions-panel';

const copy = messages.inbox;

const NO_CONTEXT: ContextPanel = { warnings: [], related: [], degraded: [] };

export interface InboxDetailProps {
  inboxItemId: string;
  tab: InboxTab;
  layout: 'row' | 'bar';
  timeZone: string;
  busy: boolean;
  onSnooze(item: InboxItemView, choice: SnoozeChoice): void;
  onDiscard(item: InboxItemView): void;
  onRestore(item: InboxItemView): void;
  onAppend(item: InboxItemView, target: Pick<SearchHit, 'entityId'>): void;
  onCreate(item: InboxItemView): void;
  onPickPage(item: InboxItemView): void;
}

type DetailState = { status: 'loading' } | { status: 'missing' } | { status: 'error' } | { status: 'ready'; item: InboxItemView };

export function InboxDetail(props: InboxDetailProps) {
  const { inboxItemId, tab, layout } = props;
  const [state, setState] = useState<DetailState>({ status: 'loading' });
  const [attempt, setAttempt] = useState(0);
  const navigate = useNavigate();

  useEffect(() => {
    let cancelled = false;
    inboxItemFn({ data: { inboxItemId } }).then(
      (item) => {
        if (!cancelled) setState({ status: 'ready', item });
      },
      (error: unknown) => {
        if (cancelled || redirectIfSessionLost(error, (to) => void navigate({ to }))) return;
        setState({ status: error instanceof AppError && error.status === 404 ? 'missing' : 'error' });
      },
    );
    return () => {
      cancelled = true;
    };
  }, [inboxItemId, attempt, navigate]);

  const retry = useCallback(() => {
    setState({ status: 'loading' });
    setAttempt((current) => current + 1);
  }, []);

  const back =
    layout === 'bar' ? (
      <Link
        to="/inbox"
        search={{ tab }}
        className="inline-flex min-h-11 items-center gap-2 self-start text-small text-fg-secondary hover:text-fg"
      >
        <ArrowLeftIcon aria-hidden="true" size={18} />
        {copy.back}
      </Link>
    ) : null;

  if (state.status !== 'ready') {
    return (
      <div className="flex flex-col gap-4 px-4 py-4 lg:px-14 lg:py-12">
        {back}
        {state.status === 'loading' ? (
          <div aria-busy="true" className="flex max-w-[640px] flex-col gap-3">
            <Skeleton className="h-10 w-48" />
            <Skeleton className="h-24" />
            <Skeleton className="h-10" />
          </div>
        ) : state.status === 'missing' ? (
          <p className="text-small text-fg-muted">{copy.missing}</p>
        ) : (
          <div className="flex flex-col items-start gap-2">
            <InlineStatus variant="danger">{copy.itemFailed}</InlineStatus>
            <Button variant="outline" onClick={retry}>
              {copy.retry}
            </Button>
          </div>
        )}
      </div>
    );
  }

  return <ItemDetail {...props} item={state.item} back={back} onItem={(item) => setState({ status: 'ready', item })} />;
}

function ItemDetail({
  item,
  back,
  layout,
  timeZone,
  busy,
  onItem,
  onSnooze,
  onDiscard,
  onRestore,
  onAppend,
  onCreate,
  onPickPage,
}: InboxDetailProps & { item: InboxItemView; back: ReactNode; onItem(item: InboxItemView): void }) {
  const open = item.status === 'new' || item.status === 'snoozed';
  // The rules that read the captured text; a finished item is not checked.
  const loadContext = useCallback(
    () => (open ? inboxContextFn({ data: { inboxItemId: item.id } }) : Promise.resolve(NO_CONTEXT)),
    [item.id, open],
  );
  const context = useAsyncData(loadContext);
  const rules = context.state.status === 'ready' ? context.state.data : NO_CONTEXT;
  const actions = (
    <ItemActions
      item={item}
      layout={layout}
      busy={busy}
      timeZone={timeZone}
      onSnooze={(choice) => onSnooze(item, choice)}
      onDiscard={() => onDiscard(item)}
      onRestore={() => onRestore(item)}
      onCreate={() => onCreate(item)}
      onPickPage={() => onPickPage(item)}
    />
  );

  return (
    <div className="flex min-h-full min-w-0 flex-1 flex-col">
      <article className="flex w-full max-w-[752px] min-w-0 flex-1 flex-col gap-5 px-4 py-4 lg:px-14 lg:py-12">
        {back}
        <ItemHeader item={item} timeZone={timeZone} />
        {rulesUnchecked(context.state) ? <WarningsUnavailable onRetry={context.reload} /> : null}
        <ContextWarnings warnings={rules.warnings} />
        {item.status === 'triaged' ? (
          <p className="text-small text-fg-muted">{copy.triaged}</p>
        ) : (
          <>
            {item.rawText === '' ? null : (
              <p className="capture-text text-title font-normal whitespace-pre-wrap text-fg">{messageBody(item.rawText, item.parsed)}</p>
            )}
            {item.url === null ? null : <CaptureLink url={item.url} />}
            <InboxFileList files={item.files} />
            <SourceEditor key={`${item.id}:${item.sourceLabel ?? ''}`} item={item} onItem={onItem} />
          </>
        )}
        {layout === 'row' ? actions : null}
        {open ? (
          <SuggestionsPanel inboxItemId={item.id} busy={busy} ruleMatches={rules.related} onAppend={(target) => onAppend(item, target)} />
        ) : null}
      </article>
      {layout === 'bar' && item.status !== 'triaged' ? actions : null}
    </div>
  );
}

function ItemHeader({ item, timeZone }: { item: InboxItemView; timeZone: string }) {
  const now = new Date();
  const meta = firstMessageMeta(item.parsed);
  const aging = item.status !== 'discarded' && isAging(item.createdAt, now);
  const age = ageLabel(item.createdAt, now);
  const name = meta?.sender ?? copy.adapters[item.sourceAdapter];
  const when = meta?.sentAt ? formatSentDateTime(meta.sentAt) : age;
  const label = meta === null ? (item.sourceLabel ?? copy.noSource) : item.sourceLabel;

  return (
    <header className="flex min-w-0 flex-wrap items-center gap-3">
      <span aria-hidden="true" className="flex size-8 shrink-0 items-center justify-center rounded-pill bg-surface-raised text-micro font-medium text-fg">
        {meta === null ? <SourceIcon adapter={item.sourceAdapter} /> : initials(meta.sender)}
      </span>
      {/* On a phone the age badge drops to its own line, so the sender and time are not cut short. */}
      <div className="min-w-0 flex-1 max-sm:basis-[calc(100%-2.75rem)]">
        <h2 className="truncate text-small font-medium text-fg">{name}</h2>
        {/* Only the label gives way on a narrow line: a long one must not push the time out of sight. */}
        <p className="font-mono text-micro tracking-[0.04em] break-words text-fg-muted uppercase sm:flex">
          {meta === null ? (
            <>
              <span className="sm:shrink-0 sm:whitespace-pre">{when} · </span>
              <span className="sm:min-w-0 sm:truncate">{label}</span>
            </>
          ) : (
            <>
              {label === null ? null : <span className="sm:min-w-0 sm:truncate">{label}</span>}
              <span className="sm:shrink-0 sm:whitespace-pre">
                {label === null ? '' : ' · '}
                {when}
              </span>
            </>
          )}
        </p>
      </div>
      <span
        className={cn(
          'inline-flex items-center gap-1.5 rounded-pill bg-surface-raised px-2.5 py-1 text-micro text-fg-secondary',
          !aging && item.status === 'new' && 'sr-only',
        )}
      >
        {aging ? <span aria-hidden="true" className="size-1.5 rounded-pill bg-attention" /> : null}
        {item.status === 'discarded' && item.discardedAt !== null
          ? copy.purgeIn(purgeCountdownDays(item.discardedAt, now))
          : item.status === 'snoozed' && item.snoozedUntil !== null && new Date(item.snoozedUntil) > now
            ? copy.wakesAt(snoozedUntilLabel(item.snoozedUntil, now, timeZone))
            : copy.inInbox(age)}
      </span>
    </header>
  );
}

// The sender's first two initials, an honest placeholder for a face the app does not have.
function initials(sender: string): string {
  const letters = sender.match(/\p{L}+/gu) ?? [];
  return letters
    .slice(0, 2)
    .map((word) => [...word][0] ?? '')
    .join('')
    .toLocaleUpperCase('id-ID');
}

function SourceEditor({ item, onItem }: { item: InboxItemView; onItem(item: InboxItemView): void }) {
  const fieldId = useId();
  const navigate = useNavigate();
  const { suggestions } = useSourceSuggestions();
  const saved = item.sourceLabel ?? '';
  const [value, setValue] = useState(saved);
  const [saving, setSaving] = useState(false);
  const changed = visibleText(value) !== saved;

  async function save(event: FormEvent): Promise<void> {
    event.preventDefault();
    if (saving || !changed) return;
    setSaving(true);
    try {
      const next = await updateCaptureSourceFn({
        data: { inboxItemId: item.id, sourceLabel: visibleText(value) === '' ? null : visibleText(value) },
      });
      onItem(next);
      notifyInboxChanged();
      toast(copy.sourceSaved);
    } catch (error) {
      const shown = messageForError(error);
      if (shown.kind === 'redirect_login') {
        await navigate({ to: '/login' });
        return;
      }
      toast.error(shown.kind === 'toast' ? shown.text : messages.errors.invalidField);
    } finally {
      setSaving(false);
    }
  }

  return (
    <form onSubmit={(event) => void save(event)} className="flex max-w-[400px] flex-col gap-3">
      <SourceField id={fieldId} label={messages.capture.source.label} value={value} onChange={setValue} suggestions={suggestions} />
      {changed ? (
        <Button type="submit" variant="secondary" loading={saving} className="self-start">
          {copy.saveSource}
        </Button>
      ) : null}
    </form>
  );
}
