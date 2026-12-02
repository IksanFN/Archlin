import type { FailureItem } from '@archlin/platform/contracts';
import { Button } from '@archlin/ui/components/button';
import { InlineStatus } from '@archlin/ui/components/inline-status';
import { toast } from '@archlin/ui/components/sonner';
import { useLeaving } from '@archlin/ui/lib/use-leaving';
import { WarningIcon } from '@phosphor-icons/react/ssr';
import { useState } from 'react';
import { messages } from '~/i18n/id';
import { messageForError } from '~/lib/client-errors';
import { formatRelative } from '~/lib/format-time';
import { dismissDeliveryFn, retryAllFailuresFn, retryDeliveryFn, retryEmbeddingFn } from '~/server/functions/status';

const copy = messages.systemStatus;
const COUNT_FORMAT = new Intl.NumberFormat('id-ID');
const EMPTY_KEYS: ReadonlySet<string> = new Set();

function failureKey(item: FailureItem): string {
  return item.kind === 'delivery' ? `delivery:${item.eventId}:${item.handlerId}` : `embedding:${item.entityId}`;
}

interface FailuresSectionProps {
  failures: readonly FailureItem[];
  now: Date;
  onChanged: () => Promise<void>;
  onUnauthorized: () => void;
}

export function FailuresSection({ failures, now, onChanged, onUnauthorized }: FailuresSectionProps) {
  const leaving = useLeaving<string>();
  const [hidden, setHidden] = useState<{ snapshot: readonly FailureItem[]; keys: Set<string> }>(() => ({
    snapshot: failures,
    keys: new Set(),
  }));
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [retryingAll, setRetryingAll] = useState(false);

  const hiddenKeys = hidden.snapshot === failures ? hidden.keys : EMPTY_KEYS;
  const visible = failures.filter((item) => !hiddenKeys.has(failureKey(item)));

  function reportError(error: unknown): void {
    const presentation = messageForError(error);
    if (presentation.kind === 'redirect_login') onUnauthorized();
    else if (presentation.kind === 'toast') toast.error(presentation.text);
  }

  async function runRowAction(item: FailureItem, action: 'retry' | 'dismiss'): Promise<void> {
    const key = failureKey(item);
    const token = `${key}:${action}`;
    setBusyAction(token);
    try {
      if (item.kind === 'delivery') {
        if (action === 'dismiss') await dismissDeliveryFn({ data: { eventId: item.eventId, handlerId: item.handlerId } });
        else await retryDeliveryFn({ data: { eventId: item.eventId, handlerId: item.handlerId } });
      } else {
        await retryEmbeddingFn({ data: { entityId: item.entityId } });
      }
      await leaving.leave(key);
      setHidden((current) => {
        const next = new Set(current.snapshot === failures ? current.keys : undefined);
        next.add(key);
        return { snapshot: failures, keys: next };
      });
      await onChanged();
    } catch (error) {
      reportError(error);
    } finally {
      setBusyAction(null);
    }
  }

  async function handleRetryAll(): Promise<void> {
    setRetryingAll(true);
    try {
      await retryAllFailuresFn({ data: {} });
      await onChanged();
    } catch (error) {
      reportError(error);
    } finally {
      setRetryingAll(false);
    }
  }

  return (
    <section aria-label={copy.sections.failures} className="border-b border-line-subtle py-7">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <h2 className="flex items-baseline gap-2 font-mono text-micro font-medium uppercase tracking-[0.04em] text-fg-muted">
          <span>{copy.sections.failures}</span>
          {visible.length > 0 ? <span className="text-attention tabular-nums">{COUNT_FORMAT.format(visible.length)}</span> : null}
        </h2>
        {visible.length >= 2 ? (
          <Button
            variant="secondary"
            loading={retryingAll}
            disabled={busyAction !== null}
            className="[@media(pointer:coarse)]:min-h-11"
            onClick={() => void handleRetryAll()}
          >
            {copy.failures.retryAll}
          </Button>
        ) : null}
      </div>

      {visible.length === 0 ? (
        <InlineStatus variant="success">{copy.failures.empty}</InlineStatus>
      ) : (
        <ul className="divide-y divide-line-subtle">
          {visible.map((item) => {
            const key = failureKey(item);
            const reason = copy.errors[item.errorCode] ?? copy.failures.unknownError;
            const at = item.kind === 'delivery' ? item.createdAt : item.requestedAt;
            const meta = `${reason} · ${copy.failures.attempts(item.attempts)} · ${formatRelative(new Date(at), now)}`;
            const retryToken = `${key}:retry`;
            const dismissToken = `${key}:dismiss`;

            return (
              <li
                key={key}
                data-leaving={leaving.isLeaving(key) ? 'true' : undefined}
                className="flex flex-col gap-2 py-4 first:pt-1 last:pb-1 sm:flex-row sm:items-center sm:justify-between sm:gap-6"
              >
                <div className="flex min-w-0 items-start gap-3">
                  <WarningIcon aria-hidden="true" size={18} className="mt-0.5 shrink-0 text-attention" />
                  <div className="min-w-0 flex-1">
                    {item.kind === 'delivery' ? (
                      <p className="break-all font-mono text-small font-medium text-fg">{item.handlerId}</p>
                    ) : (
                      <p className="break-words text-small font-medium text-fg">
                        {item.title === '' ? messages.page.untitled : item.title}
                      </p>
                    )}
                    <p className="mt-0.5 text-micro text-fg-muted">{meta}</p>
                  </div>
                </div>

                <div className="flex shrink-0 flex-wrap items-center gap-1 pl-[30px] sm:pl-0">
                  <Button
                    variant="ghost"
                    loading={busyAction === retryToken}
                    disabled={retryingAll || (busyAction !== null && busyAction !== retryToken)}
                    className="[@media(pointer:coarse)]:min-h-11"
                    onClick={() => void runRowAction(item, 'retry')}
                  >
                    {copy.failures.retry}
                  </Button>
                  {item.kind === 'delivery' ? (
                    <Button
                      variant="ghost"
                      loading={busyAction === dismissToken}
                      disabled={retryingAll || (busyAction !== null && busyAction !== dismissToken)}
                      className="[@media(pointer:coarse)]:min-h-11"
                      onClick={() => void runRowAction(item, 'dismiss')}
                    >
                      {copy.failures.dismiss}
                    </Button>
                  ) : null}
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
