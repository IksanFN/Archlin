import type { NotificationScreen, PushDeviceView } from '@archlin/platform/contracts';
import { describeUserAgent } from '@archlin/platform/contracts';
import { Button } from '@archlin/ui/components/button';
import { InlineStatus } from '@archlin/ui/components/inline-status';
import { toast } from '@archlin/ui/components/sonner';
import { useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import { messages } from '~/i18n/id';
import { messageForError } from '~/lib/client-errors';
import { endpointHash, lastSentLabel, webPushState } from '~/lib/notification-form';
import { currentEndpoint, disablePush, enablePush, pushSupport } from '~/lib/push-client';
import type { PushSupport } from '~/lib/push-client';
import { removePushDeviceFn } from '~/server/functions/notifications';
import { SettingsGroup, SettingsRow } from '../settings-row';

const copy = messages.notificationSettings;

interface ThisBrowser {
  support: PushSupport;
  // SHA-256 of this browser's own endpoint, or null when it has no subscription.
  hash: string | null;
}

async function readThisBrowser(): Promise<ThisBrowser> {
  const support = pushSupport();
  const endpoint = await currentEndpoint();
  return { support, hash: endpoint === null ? null : await endpointHash(endpoint) };
}

function report(error: unknown): void {
  const shown = messageForError(error);
  if (shown.kind === 'toast') toast.error(shown.text);
  else toast.error(messages.errors.invalidField);
}

// Only the browser can tell whether it holds a subscription, so this is read after mount and after each change.
function useThisBrowser(): { own: ThisBrowser | null; refresh(): void } {
  const [own, setOwn] = useState<ThisBrowser | null>(null);
  const [round, setRound] = useState(0);
  useEffect(() => {
    let cancelled = false;
    readThisBrowser().then(
      (next) => {
        if (!cancelled) setOwn(next);
      },
      // A browser that cannot say keeps the offer to turn notifications on.
      () => {
        if (!cancelled) setOwn({ support: pushSupport(), hash: null });
      },
    );
    return () => {
      cancelled = true;
    };
  }, [round]);
  return { own, refresh: () => setRound((current) => current + 1) };
}

export function DeviceSections({ screen, webPushToggle, onChanged }: { screen: NotificationScreen; webPushToggle: ReactNode; onChanged(): void }) {
  const { own, refresh } = useThisBrowser();
  const [busy, setBusy] = useState(false);
  const now = new Date();

  async function run(action: () => Promise<void>): Promise<void> {
    setBusy(true);
    try {
      await action();
    } catch (error) {
      report(error);
    } finally {
      setBusy(false);
      refresh();
      onChanged();
    }
  }

  function enable(): void {
    const key = screen.vapidPublicKey;
    if (key === null) return;
    void run(async () => {
      if ((await enablePush(key)) === 'enabled') toast(copy.enabled);
    });
  }

  function disable(): void {
    void run(async () => {
      await disablePush();
      toast(copy.disabled);
    });
  }

  function remove(device: PushDeviceView): void {
    void run(async () => {
      // This browser would register itself again on its next start unless its own subscription goes too.
      if (own?.hash === device.endpointHash) await disablePush();
      else await removePushDeviceFn({ data: { deviceId: device.id } });
      toast(copy.removed);
    });
  }

  return (
    <>
      <SettingsGroup label={copy.webPushGroup}>
        <SettingsRow inline title={copy.webPush} description={copy.webPushHint}>
          {webPushToggle}
        </SettingsRow>
        {own === null ? null : (
          <ThisDevice screen={screen} own={own} busy={busy} onEnable={enable} onDisable={disable} />
        )}
      </SettingsGroup>
      <SettingsGroup label={copy.devicesGroup}>
        {screen.devices.length === 0 ? (
          <p className="border-b border-line-subtle py-[18px] text-small text-fg-muted">{copy.noDevices}</p>
        ) : (
          screen.devices.map((device) => {
            const name = describeUserAgent(device.userAgent);
            return (
              <SettingsRow
                inline
                key={device.id}
                title={name}
                description={lastSentLabel(device.lastSuccessAt, now, screen.settings.timezone)}
              >
                <Button
                  variant="ghost"
                  disabled={busy}
                  aria-label={copy.removeDevice(name)}
                  onClick={() => remove(device)}
                  className="pointer-coarse:h-11"
                >
                  {copy.remove}
                </Button>
              </SettingsRow>
            );
          })
        )}
      </SettingsGroup>
    </>
  );
}

function ThisDevice({
  screen,
  own,
  busy,
  onEnable,
  onDisable,
}: {
  screen: NotificationScreen;
  own: ThisBrowser;
  busy: boolean;
  onEnable(): void;
  onDisable(): void;
}) {
  const state = webPushState(screen, own.support, own.hash);
  if (state === 'active') {
    return (
      <SettingsRow title={copy.active}>
        <Button variant="ghost" loading={busy} onClick={onDisable} className="pointer-coarse:h-11">
          {copy.disable}
        </Button>
      </SettingsRow>
    );
  }
  if (state === 'inactive') {
    return (
      <SettingsRow title={copy.thisDevice} description={copy.notActive}>
        <Button loading={busy} onClick={onEnable} className="w-full pointer-coarse:h-12 sm:w-auto">
          {copy.enable}
        </Button>
      </SettingsRow>
    );
  }
  return (
    <div className="border-b border-line-subtle py-[18px]">
      <InlineStatus variant={state === 'denied' ? 'attention' : 'info'}>
        {state === 'denied' ? copy.denied : state === 'unsupported' ? copy.unsupported : copy.unconfigured}
      </InlineStatus>
    </div>
  );
}
