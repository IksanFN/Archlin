import { KB_APPEND_TARGET } from '@archlin/modules-knowledge/shared';
import type { InboxItemView, InboxTab, SearchHit, TriageResult } from '@archlin/platform/contracts';
import { Button } from '@archlin/ui/components/button';
import { InlineStatus } from '@archlin/ui/components/inline-status';
import { Skeleton } from '@archlin/ui/components/skeleton';
import { toast } from '@archlin/ui/components/sonner';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@archlin/ui/components/tabs';
import { useLeaving } from '@archlin/ui/lib/use-leaving';
import { cn } from '@archlin/ui/lib/utils';
import { EmptyState } from '@archlin/ui/shell/empty-state';
import { AlarmIcon, TrashIcon, TrayIcon } from '@phosphor-icons/react/ssr';
import { useNavigate } from '@tanstack/react-router';
import { useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { useQuickNote } from '~/components/capture/quick-note-provider';
import { messages } from '~/i18n/id';
import { messageForError } from '~/lib/client-errors';
import { notifyInboxChanged } from '~/lib/inbox-sync';
import { notifyTreeMutation } from '~/lib/tree-sync';
import { AppError } from '~/server/errors';
import { discardInboxItemFn, restoreInboxItemFn, snoozeInboxItemFn, triageInboxItemFn } from '~/server/functions/capture';
import { AppendPickerDialog } from './append-picker-dialog';
import { InboxDetail } from './inbox-detail';
import { InboxRow } from './inbox-row';
import type { SnoozeChoice } from './snooze-menu';
import { TriageNewPageDialog } from './triage-new-page-dialog';
import { useInboxList } from './use-inbox-list';

const copy = messages.inbox;
const TABS: readonly InboxTab[] = ['new', 'snoozed', 'discarded'];
// The list keeps 400px beside the detail only where the sidebar leaves room for both.
const WIDE_QUERY = '(min-width: 1024px)';

function subscribeWide(onChange: () => void): () => void {
  const query = window.matchMedia(WIDE_QUERY);
  query.addEventListener('change', onChange);
  return () => query.removeEventListener('change', onChange);
}

function useWideLayout(): boolean {
  return useSyncExternalStore(
    subscribeWide,
    () => window.matchMedia(WIDE_QUERY).matches,
    () => false,
  );
}

export interface InboxPageProps {
  tab: InboxTab;
  itemId: string | undefined;
  timeZone: string;
}

export function InboxPage({ tab, itemId, timeZone }: InboxPageProps) {
  const navigate = useNavigate();
  const wide = useWideLayout();
  const list = useInboxList(tab);
  const leaving = useLeaving<string>();
  const quickNote = useQuickNote();
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  // Bumped when the open item changed on the server, so the detail reads it again.
  const [revision, setRevision] = useState(0);
  const [creating, setCreating] = useState<InboxItemView | null>(null);
  const [appending, setAppending] = useState<InboxItemView | null>(null);

  const items = list.state.status === 'ready' ? list.state.items : [];
  const selectedId = itemId ?? (wide ? items[0]?.id : undefined);
  const empty = list.state.status === 'ready' && items.length === 0;
  // The reader may open another item, tab or the list while an action is still running.
  const selectedRef = useRef(selectedId);
  useLayoutEffect(() => {
    selectedRef.current = selectedId;
  }, [selectedId]);

  const select = (next: string | undefined) => navigate({ to: '/inbox', search: { tab, item: next }, replace: true });

  function refreshItem(): void {
    notifyInboxChanged();
    setRevision((current) => current + 1);
  }

  async function showFailure(error: unknown): Promise<void> {
    const shown = messageForError(error);
    if (shown.kind === 'redirect_login') {
      await navigate({ to: '/login' });
      return;
    }
    toast.error(shown.kind === 'toast' ? shown.text : messages.errors.invalidField);
    // Another tab or device moved the item, so both panes show the server's state again.
    if (error instanceof AppError && (error.status === 404 || error.status === 409)) refreshItem();
  }

  async function act(inboxItemId: string, run: () => Promise<unknown>, leavesTab: boolean): Promise<boolean> {
    if (busyRef.current) return false;
    busyRef.current = true;
    setBusy(true);
    try {
      await run();
      const index = items.findIndex((item) => item.id === inboxItemId);
      if (!leavesTab || index < 0) {
        refreshItem();
        return true;
      }
      const next = items[index + 1]?.id ?? items[index - 1]?.id;
      await leaving.leave(inboxItemId);
      const stillHere = selectedRef.current === inboxItemId;
      // Before the leaving state is released, or the row paints again until the reload answers.
      list.remove(inboxItemId);
      if (stillHere) await select(next);
      notifyInboxChanged();
      return true;
    } catch (error) {
      await showFailure(error);
      return false;
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }

  const snooze = (item: InboxItemView, choice: SnoozeChoice) =>
    void act(item.id, () => snoozeInboxItemFn({ data: { inboxItemId: item.id, ...choice } }), tab !== 'snoozed');

  const restore = (inboxItemId: string) => void act(inboxItemId, () => restoreInboxItemFn({ data: { inboxItemId } }), tab === 'discarded');

  // Runs from a toast after the list has moved on, so it only asks for fresh data.
  async function undoDiscard(inboxItemId: string): Promise<void> {
    try {
      await restoreInboxItemFn({ data: { inboxItemId } });
      refreshItem();
    } catch (error) {
      await showFailure(error);
    }
  }

  async function discard(item: InboxItemView): Promise<void> {
    const done = await act(item.id, () => discardInboxItemFn({ data: { inboxItemId: item.id } }), tab !== 'discarded');
    if (done) toast(copy.discarded, { action: { label: copy.restore, onClick: () => void undoDiscard(item.id) } });
  }

  async function append(item: InboxItemView, hit: Pick<SearchHit, 'entityId'>): Promise<void> {
    await act(
      item.id,
      async () => {
        const result = await triageInboxItemFn({ data: { inboxItemId: item.id, targetId: KB_APPEND_TARGET, input: { entityId: hit.entityId } } });
        toast(copy.suggestions.appended(result.title === '' ? messages.page.untitled : result.title), {
          action: {
            label: copy.suggestions.openNote,
            onClick: () => void navigate({ to: '/s/$spaceSlug/p/$entityId', params: { spaceSlug: result.spaceSlug, entityId: result.entityId } }),
          },
        });
      },
      true,
    );
  }

  function openCreatedNote(result: TriageResult): void {
    setCreating(null);
    notifyTreeMutation();
    notifyInboxChanged();
    void navigate({
      to: '/s/$spaceSlug/p/$entityId',
      params: { spaceSlug: result.spaceSlug, entityId: result.entityId },
      search: { focus: 'whenToUse' },
    });
  }

  const dialogs = (
    <>
      <TriageNewPageDialog
        item={creating}
        onClose={() => setCreating(null)}
        onDone={openCreatedNote}
        onFailure={(error) => {
          setCreating(null);
          void showFailure(error);
        }}
      />
      <AppendPickerDialog item={appending} onClose={() => setAppending(null)} onPick={(item, hit) => void append(item, hit)} />
    </>
  );

  const emptyState = empty ? <TabEmpty tab={tab} onQuickNote={quickNote.open} /> : null;
  const now = new Date();

  const listPane = (
    <div className="flex min-w-0 flex-col px-3 pb-6">
      <div className="flex items-baseline justify-between gap-3 px-3 pt-6 pb-2 max-nav:sr-only">
        <h1 className="text-title font-semibold text-fg">{copy.title}</h1>
        {tab === 'new' ? <span className="font-mono text-micro tracking-[0.04em] text-fg-muted uppercase">{copy.oldestFirst}</span> : null}
      </div>
      <Tabs value={tab} onValueChange={(value) => void navigate({ to: '/inbox', search: { tab: value as InboxTab } })}>
        <TabsList className="px-1">
          {TABS.map((name) => (
            <TabsTrigger key={name} value={name} className="[@media(pointer:coarse)]:h-11">
              {copy.tabCount(copy.tabs[name], list.counts?.[name] ?? 0)}
            </TabsTrigger>
          ))}
        </TabsList>
        <TabsContent value={tab} className="flex min-w-0 flex-col gap-3 pt-2">
          {list.state.status === 'loading' ? (
            <div aria-busy="true" aria-label={messages.common.loading} className="flex flex-col gap-3 px-3 pt-2">
              {[0, 1, 2, 3].map((row) => (
                <Skeleton key={row} className="h-14" />
              ))}
            </div>
          ) : list.state.status === 'error' ? (
            <div className="flex flex-col items-start gap-2 pt-2">
              <InlineStatus variant="danger" className="w-full">
                {copy.loadFailed}
              </InlineStatus>
              <Button variant="outline" onClick={list.retry}>
                {copy.retry}
              </Button>
            </div>
          ) : empty ? (
            wide ? null : (
              emptyState
            )
          ) : (
            <>
              <ul aria-label={copy.listLabel} className="flex min-w-0 flex-col">
                {items.map((item) => (
                  <InboxRow
                    key={item.id}
                    item={item}
                    tab={tab}
                    selected={wide && item.id === selectedId}
                    leaving={leaving.isLeaving(item.id)}
                    now={now}
                    timeZone={timeZone}
                    onRestore={() => restore(item.id)}
                  />
                ))}
              </ul>
              {list.moreFailed ? <InlineStatus variant="danger">{copy.loadFailed}</InlineStatus> : null}
              {list.canLoadMore ? (
                <Button variant="secondary" loading={list.loadingMore} onClick={() => void list.loadMore()}>
                  {copy.loadMore}
                </Button>
              ) : null}
            </>
          )}
        </TabsContent>
      </Tabs>
    </div>
  );

  const detail =
    selectedId === undefined ? null : (
      <InboxDetail
        key={`${selectedId}:${revision}`}
        inboxItemId={selectedId}
        tab={tab}
        layout={wide ? 'row' : 'bar'}
        timeZone={timeZone}
        busy={busy}
        onSnooze={snooze}
        onDiscard={(item) => void discard(item)}
        onRestore={(item) => restore(item.id)}
        onAppend={(item, hit) => void append(item, hit)}
        onCreate={setCreating}
        onPickPage={setAppending}
      />
    );

  if (!wide) {
    return (
      <div className="flex min-w-0 flex-1 flex-col">
        {detail === null ? (
          listPane
        ) : (
          // Fills the screen under the phone header, so the action bar sits on the bottom edge under a short message too.
          <div className="flex min-h-[calc(100dvh-3.5rem)] min-w-0 flex-col nav:min-h-dvh">
            <h1 className="sr-only">{copy.title}</h1>
            {detail}
          </div>
        )}
        {dialogs}
      </div>
    );
  }

  return (
    <div className="grid h-dvh min-w-0 grid-cols-[400px_minmax(0,1fr)]">
      <div className="min-h-0 overflow-y-auto border-r border-line-subtle">{listPane}</div>
      <div className={cn('flex min-h-0 min-w-0 flex-col overflow-y-auto', detail === null && 'justify-center p-10')}>
        {detail ?? (emptyState === null ? <p className="text-center text-small text-fg-muted">{list.state.status === 'ready' ? copy.pick : null}</p> : emptyState)}
      </div>
      {dialogs}
    </div>
  );
}

function TabEmpty({ tab, onQuickNote }: { tab: InboxTab; onQuickNote(): void }) {
  const { empty } = copy;
  if (tab === 'new') {
    return (
      <EmptyState
        icon={TrayIcon}
        title={empty.newTitle}
        body={empty.newBody}
        actions={<Button onClick={onQuickNote}>{messages.capture.quickNote.label}</Button>}
        className="mx-auto w-full max-w-lg"
      />
    );
  }
  return tab === 'snoozed' ? (
    <EmptyState icon={AlarmIcon} title={empty.snoozedTitle} body={empty.snoozedBody} className="mx-auto w-full max-w-lg" />
  ) : (
    <EmptyState icon={TrashIcon} title={empty.discardedTitle} body={empty.discardedBody} className="mx-auto w-full max-w-lg" />
  );
}
