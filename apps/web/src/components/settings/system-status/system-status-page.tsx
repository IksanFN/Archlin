import type { SystemStatus } from '@archlin/platform/contracts';
import { Button } from '@archlin/ui/components/button';
import { InlineStatus } from '@archlin/ui/components/inline-status';
import { Skeleton } from '@archlin/ui/components/skeleton';
import { toast } from '@archlin/ui/components/sonner';
import { LockSimpleIcon } from '@phosphor-icons/react/ssr';
import { useNavigate } from '@tanstack/react-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import { messages } from '~/i18n/id';
import { messageForError } from '~/lib/client-errors';
import { systemStatusFn } from '~/server/functions/status';
import { FailuresSection } from './failures-section';
import { OutboxSection } from './outbox-section';
import { SearchSection } from './search-section';
import { BackupSection, StorageSection } from './storage-section';
import { WorkerSection } from './worker-section';

const copy = messages.systemStatus;

type LoadState = { status: 'loading' } | { status: 'error' } | { status: 'ready'; data: SystemStatus };

const SKELETON_SECTIONS: readonly { label: string; rows: number }[] = [
  { label: copy.sections.worker, rows: 2 },
  { label: copy.sections.search, rows: 4 },
  { label: copy.sections.outbox, rows: 2 },
  { label: copy.sections.failures, rows: 2 },
  { label: copy.sections.storage, rows: 2 },
  { label: copy.sections.backup, rows: 1 },
];

function StatusSkeleton() {
  return (
    <div role="status" aria-label={messages.common.loading}>
      {SKELETON_SECTIONS.map((section) => (
        <section key={section.label} aria-label={section.label} className="border-b border-line-subtle py-7">
          <h2 className="mb-4 font-mono text-micro font-medium uppercase tracking-[0.04em] text-fg-muted">
            {section.label}
          </h2>
          <div className="flex flex-col gap-3">
            {Array.from({ length: section.rows }, (_, index) => (
              <Skeleton key={index} className="h-5 w-full" />
            ))}
          </div>
        </section>
      ))}
    </div>
  );
}

export function SystemStatusPage() {
  const navigate = useNavigate();
  const [state, setState] = useState<LoadState>({ status: 'loading' });
  const [refreshing, setRefreshing] = useState(false);
  const [busyCount, setBusyCount] = useState(0);
  const seqRef = useRef(0);
  const hasDataRef = useRef(false);

  const onUnauthorized = useCallback(() => {
    void navigate({ to: '/login' });
  }, [navigate]);

  const handleBusyChange = useCallback((busy: boolean) => {
    setBusyCount((count) => Math.max(0, count + (busy ? 1 : -1)));
  }, []);

  const load = useCallback(
    async (seq: number): Promise<void> => {
      try {
        const data = await systemStatusFn({ data: {} });
        if (seq !== seqRef.current) return;
        hasDataRef.current = true;
        setState({ status: 'ready', data });
      } catch (error) {
        if (seq !== seqRef.current) return;
        const presentation = messageForError(error);
        if (presentation.kind === 'redirect_login') {
          onUnauthorized();
          return;
        }
        if (hasDataRef.current) {
          toast.error(
            presentation.kind === 'toast'
              ? presentation.text
              : (Object.values(presentation.fields)[0] ?? messages.errors.invalidField),
          );
        } else {
          setState({ status: 'error' });
        }
      }
    },
    [onUnauthorized],
  );

  const fetchStatus = useCallback(
    async (mode: 'initial' | 'refresh') => {
      const seq = ++seqRef.current;
      if (mode === 'refresh') setRefreshing(true);
      else if (!hasDataRef.current) setState({ status: 'loading' });

      try {
        await load(seq);
      } finally {
        if (seq === seqRef.current && mode === 'refresh') setRefreshing(false);
      }
    },
    [load],
  );

  useEffect(() => {
    const seq = ++seqRef.current;
    void load(seq);
    return () => {
      seqRef.current += 1;
    };
  }, [load]);

  const now = state.status === 'ready' ? new Date(state.data.checkedAt) : null;

  return (
    <div className="px-4 py-6 md:p-12">
      <div className="max-w-[760px]">
        <header className="flex items-center justify-between gap-4 border-b border-line-subtle pb-5">
          <h1 className="text-h3 text-fg md:text-h2">{copy.title}</h1>
          <Button
            variant="ghost"
            loading={refreshing}
            disabled={busyCount > 0}
            className="[@media(pointer:coarse)]:min-h-11"
            onClick={() => void fetchStatus('refresh')}
          >
            {copy.refresh}
          </Button>
        </header>

        {state.status === 'loading' ? <StatusSkeleton /> : null}

        {state.status === 'error' ? (
          <div className="flex flex-col gap-4 py-7">
            <InlineStatus variant="danger">{copy.loadFailed}</InlineStatus>
            <Button
              variant="secondary"
              className="self-start [@media(pointer:coarse)]:min-h-11"
              onClick={() => void fetchStatus('initial')}
            >
              {messages.common.retry}
            </Button>
          </div>
        ) : null}

        {state.status === 'ready' && now !== null ? (
          <>
            <WorkerSection worker={state.data.worker} now={now} />
            <SearchSection
              search={state.data.search}
              onReindexQueued={() => fetchStatus('refresh')}
              onUnauthorized={onUnauthorized}
              onBusyChange={handleBusyChange}
            />
            <OutboxSection outbox={state.data.outbox} now={now} />
            <FailuresSection
              failures={state.data.failures}
              now={now}
              onChanged={() => fetchStatus('refresh')}
              onUnauthorized={onUnauthorized}
              onBusyChange={handleBusyChange}
            />
            <StorageSection storage={state.data.storage} />
            <BackupSection backup={state.data.backup} now={now} />

            <p className="mt-6 flex items-start gap-2 text-micro text-fg-muted">
              <LockSimpleIcon aria-hidden="true" size={14} className="mt-0.5 shrink-0" />
              <span>{copy.privacyFooter}</span>
            </p>
          </>
        ) : null}
      </div>
    </div>
  );
}
