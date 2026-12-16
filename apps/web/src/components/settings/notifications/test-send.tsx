import type { DeliveryStatusView, NotificationScreen, PushDeviceView } from '@archlin/platform/contracts';
import { describeUserAgent } from '@archlin/platform/contracts';
import { Button } from '@archlin/ui/components/button';
import { InlineStatus } from '@archlin/ui/components/inline-status';
import { toast } from '@archlin/ui/components/sonner';
import { CheckCircleIcon, ClockIcon, WarningCircleIcon } from '@phosphor-icons/react/ssr';
import { useEffect, useRef, useState } from 'react';
import { messages } from '~/i18n/id';
import { messageForError } from '~/lib/client-errors';
import { deliveryLine, TEST_STATUS_POLL_LIMIT, TEST_STATUS_POLL_MS, testBlockedBy } from '~/lib/notification-form';
import { sendTestNotificationFn, testNotificationStatusFn } from '~/server/functions/notifications';
import { SettingsGroup, SettingsRow } from '../settings-row';

const copy = messages.notificationSettings;

type Run =
  | { kind: 'noTargets' }
  | { kind: 'failed' }
  | { kind: 'sent'; rows: DeliveryStatusView[]; devices: readonly PushDeviceView[] };

const wait = (ms: number): Promise<void> => new Promise((resolve) => window.setTimeout(resolve, ms));
const settled = (rows: readonly DeliveryStatusView[]): boolean =>
  rows.length > 0 && rows.every((row) => row.status !== 'pending' && row.status !== 'sending');

export function TestSend({ screen, onFinished }: { screen: NotificationScreen; onFinished(): void }) {
  const [run, setRun] = useState<Run | null>(null);
  const [sending, setSending] = useState(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const blocked = testBlockedBy(screen);

  // The worker sends it, so the screen watches the delivery rows until none is still waiting.
  async function watch(itemKey: string, devices: readonly PushDeviceView[]): Promise<void> {
    for (let attempt = 0; attempt < TEST_STATUS_POLL_LIMIT; attempt += 1) {
      await wait(TEST_STATUS_POLL_MS);
      if (!mounted.current) return;
      const rows = await testNotificationStatusFn({ data: { itemKey } });
      if (!mounted.current) return;
      setRun({ kind: 'sent', rows, devices });
      if (settled(rows)) return;
    }
  }

  async function send(): Promise<void> {
    setSending(true);
    setRun(null);
    const devices = screen.devices;
    try {
      const { itemKey, targets } = await sendTestNotificationFn({ data: {} });
      if (targets === 0) {
        setRun({ kind: 'noTargets' });
        return;
      }
      setRun({ kind: 'sent', rows: [], devices });
      await watch(itemKey, devices);
      // A delivery changes "last sent" and can remove a gone device.
      if (mounted.current) onFinished();
    } catch (error) {
      const shown = messageForError(error);
      if (shown.kind === 'toast') toast.error(shown.text);
      if (mounted.current) setRun({ kind: 'failed' });
    } finally {
      if (mounted.current) setSending(false);
    }
  }

  return (
    <SettingsGroup label={copy.testGroup}>
      <SettingsRow title={copy.testAll} description={copy.testHint}>
        <Button
          variant="secondary"
          loading={sending}
          disabled={blocked !== null}
          onClick={() => void send()}
          className="w-full pointer-coarse:h-12 sm:w-auto"
        >
          {copy.sendTest}
        </Button>
      </SettingsRow>
      {blocked === null ? null : (
        <InlineStatus variant="info" className="mt-3">
          {copy.testBlocked[blocked]}
        </InlineStatus>
      )}
      {blocked === null && screen.server.workerStale ? (
        <InlineStatus variant="attention" className="mt-3">
          {copy.workerQuiet}
        </InlineStatus>
      ) : null}
      {/* A live region that exists before its content, so the updates are announced. */}
      <div role="status" className="mt-3 flex flex-col gap-3">
        {run === null ? null : <Results run={run} />}
      </div>
    </SettingsGroup>
  );
}

function Results({ run }: { run: Run }) {
  if (run.kind === 'noTargets') return <p className="text-small text-fg-secondary">{copy.noTargets}</p>;
  if (run.kind === 'failed') return <p className="text-small text-fg-secondary">{copy.testFailed}</p>;
  // Until the first answer every device is still waiting.
  const rows: DeliveryStatusView[] =
    run.rows.length > 0 ? run.rows : run.devices.map((device) => ({ channel: 'webpush', targetId: device.id, status: 'pending', error: null }));
  return (
    <ul className="flex flex-col gap-3">
      {rows.map((row) => {
        const device = run.devices.find((candidate) => candidate.id === row.targetId);
        const name = device === undefined ? copy.unknownDevice : describeUserAgent(device.userAgent);
        const { text, tone } = deliveryLine(row.status, row.error);
        return (
          <li key={`${row.channel}:${row.targetId}`} className="flex items-start gap-2.5 text-small text-fg-secondary">
            {tone === 'ok' ? (
              <CheckCircleIcon aria-hidden="true" size={16} className="mt-0.5 shrink-0 text-success" />
            ) : tone === 'bad' ? (
              <WarningCircleIcon aria-hidden="true" size={16} className="mt-0.5 shrink-0 text-danger" />
            ) : (
              <ClockIcon aria-hidden="true" size={16} className="mt-0.5 shrink-0 text-fg-muted" />
            )}
            <span className="min-w-0 break-words">{copy.statusLine(name, text)}</span>
          </li>
        );
      })}
    </ul>
  );
}
