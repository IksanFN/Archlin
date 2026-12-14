import type { NotificationScreen } from '@archlin/platform/contracts';
import { Button } from '@archlin/ui/components/button';
import { FormField } from '@archlin/ui/components/form-field';
import { InlineStatus } from '@archlin/ui/components/inline-status';
import { Input } from '@archlin/ui/components/input';
import { Skeleton } from '@archlin/ui/components/skeleton';
import { toast } from '@archlin/ui/components/sonner';
import { Switch } from '@archlin/ui/components/switch';
import { Link } from '@tanstack/react-router';
import { LockSimpleIcon } from '@phosphor-icons/react/ssr';
import { useCallback, useState } from 'react';
import type { FormEvent } from 'react';
import { messages } from '~/i18n/id';
import { messageForError } from '~/lib/client-errors';
import { formChanged, formFromSettings, inputFromForm, quietSummary } from '~/lib/notification-form';
import type { NotificationFormState } from '~/lib/notification-form';
import { timeZoneLabel } from '~/lib/schedule-summary';
import { useAsyncData } from '~/lib/use-async-data';
import { notificationScreenFn, updateNotificationSettingsFn } from '~/server/functions/notifications';
import { SettingsGroup, SettingsRow } from '../settings-row';
import { DeviceSections } from './device-section';
import { TestSend } from './test-send';

const copy = messages.notificationSettings;

export function NotificationsPage() {
  const load = useCallback(() => notificationScreenFn({ data: {} }), []);
  const { state, reload } = useAsyncData(load);

  return (
    <div className="flex min-w-0 flex-col gap-8 px-4 py-6 md:p-12">
      <header className="flex max-w-[760px] flex-col gap-3">
        <h1 className="text-h3 text-fg md:text-h2">{copy.title}</h1>
        <p className="text-body text-fg-muted">{copy.description}</p>
      </header>
      <div className="max-w-[760px] min-w-0">
        {state.status === 'loading' ? (
          <div role="status" aria-label={messages.common.loading} className="grid gap-4">
            <Skeleton className="h-16" />
            <Skeleton className="h-16" />
            <Skeleton className="h-16" />
          </div>
        ) : state.status === 'error' ? (
          <div className="flex flex-col items-start gap-3">
            <InlineStatus variant="danger">{copy.loadFailed}</InlineStatus>
            <Button variant="outline" onClick={reload}>
              {messages.common.retry}
            </Button>
          </div>
        ) : (
          <Screen screen={state.data} onChanged={reload} />
        )}
        <p className="mt-10 flex items-center justify-center gap-2 text-micro text-fg-muted">
          <LockSimpleIcon aria-hidden="true" size={12} />
          {messages.today.privacyFooter}
        </p>
      </div>
    </div>
  );
}

// The form keeps what is typed while the rest of the screen reloads around it.
function Screen({ screen, onChanged }: { screen: NotificationScreen; onChanged(): void }) {
  const [form, setForm] = useState(() => formFromSettings(screen.settings));
  const [errors, setErrors] = useState<Partial<Record<'digestTime' | 'quietStart' | 'quietEnd' | 'emailTo', string>>>({});
  const [saving, setSaving] = useState(false);
  const changed = formChanged(form, screen.settings);
  const zone = timeZoneLabel(screen.settings.timezone, new Date());
  const quiet = quietSummary(form);

  function update(next: Partial<NotificationFormState>): void {
    setForm((current) => ({ ...current, ...next }));
    setErrors({});
  }

  async function save(event: FormEvent): Promise<void> {
    event.preventDefault();
    if (saving || !changed) return;
    const missing = (['digestTime', 'quietStart', 'quietEnd'] as const).filter((field) => form[field] === '');
    if (missing.length > 0) {
      setErrors(Object.fromEntries(missing.map((field) => [field, copy.timeRequired])));
      return;
    }
    setSaving(true);
    try {
      const saved = await updateNotificationSettingsFn({ data: inputFromForm(form) });
      setForm(formFromSettings(saved));
      toast(copy.saved);
      onChanged();
    } catch (error) {
      const shown = messageForError(error);
      if (shown.kind === 'field' && shown.fields.emailTo !== undefined) setErrors({ emailTo: copy.emailInvalid });
      else if (shown.kind === 'toast') toast.error(shown.text);
      else toast.error(messages.errors.invalidField);
    } finally {
      setSaving(false);
    }
  }

  return (
    <form noValidate onSubmit={(event) => void save(event)}>
      <SettingsGroup label={copy.digestGroup}>
        <SettingsRow inline title={copy.digestTime} description={copy.zoneHint(zone)}>
          <TimeField label={copy.digestTime} value={form.digestTime} error={errors.digestTime} onChange={(digestTime) => update({ digestTime })} />
        </SettingsRow>
        <SettingsRow inline title={copy.skipWeekends}>
          <Switch checked={form.skipWeekends} onCheckedChange={(skipWeekends) => update({ skipWeekends })} aria-label={copy.skipWeekends} />
        </SettingsRow>
      </SettingsGroup>

      <SettingsGroup label={copy.quietGroup}>
        <SettingsRow inline title={copy.quietStart}>
          <TimeField label={copy.quietStart} value={form.quietStart} error={errors.quietStart} onChange={(quietStart) => update({ quietStart })} />
        </SettingsRow>
        <SettingsRow inline title={copy.quietEnd}>
          <TimeField label={copy.quietEnd} value={form.quietEnd} error={errors.quietEnd} onChange={(quietEnd) => update({ quietEnd })} />
        </SettingsRow>
        {quiet === '' ? null : <p className="pt-3 text-small text-fg-muted">{copy.quietEffect(quiet)}</p>}
      </SettingsGroup>

      <DeviceSections
        screen={screen}
        onChanged={onChanged}
        webPushToggle={<Switch checked={form.webpush} onCheckedChange={(webpush) => update({ webpush })} aria-label={copy.webPush} />}
      />

      <TestSend screen={screen} onFinished={onChanged} />

      <SettingsGroup label={copy.emailGroup}>
        <SettingsRow inline title={copy.emailDigest} description={copy.emailHint}>
          <Switch
            checked={form.email}
            onCheckedChange={(email) => update({ email })}
            aria-label={copy.emailDigest}
            // Still usable to turn it off when the server has lost its mail settings.
            disabled={!screen.server.email && !form.email}
          />
        </SettingsRow>
        {screen.server.email ? null : (
          <InlineStatus variant="info" className="mt-3">
            {screen.server.workerSeenAt === null ? copy.emailUnknown : copy.emailUnconfigured}
          </InlineStatus>
        )}
        <SettingsRow title={copy.emailAddress}>
          <FormField label={copy.emailAddress} error={errors.emailTo} className="w-full sm:w-[280px] [&>label]:sr-only">
            {(control) => (
              <Input
                {...control}
                type="email"
                autoComplete="email"
                value={form.emailTo}
                onChange={(event) => update({ emailTo: event.target.value })}
                className="[@media(pointer:coarse)]:h-11"
              />
            )}
          </FormField>
        </SettingsRow>
      </SettingsGroup>

      <div className="flex flex-wrap items-baseline justify-between gap-3 text-small text-fg-muted">
        <span>{copy.zone(zone)}</span>
        <Link to="/settings/security" className="rounded-sm font-medium text-fg hover:underline">
          {copy.profileLink}
        </Link>
      </div>
      <div className="mt-8 flex justify-end">
        <Button type="submit" loading={saving} disabled={!changed} className="w-full pointer-coarse:h-12 sm:w-auto">
          {copy.save}
        </Button>
      </div>
    </form>
  );
}

function TimeField({
  label,
  value,
  error,
  onChange,
}: {
  label: string;
  value: string;
  error: string | undefined;
  onChange(value: string): void;
}) {
  return (
    <FormField label={label} error={error} className="w-[140px] [&>label]:sr-only">
      {(control) => (
        <Input {...control} type="time" value={value} onChange={(event) => onChange(event.target.value)} className="[@media(pointer:coarse)]:h-11" />
      )}
    </FormField>
  );
}
