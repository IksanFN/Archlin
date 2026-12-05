import { visibleText } from '@archlin/platform/contracts';
import type { InboxItemView } from '@archlin/platform/contracts';
import { Button } from '@archlin/ui/components/button';
import { InlineStatus } from '@archlin/ui/components/inline-status';
import { toast } from '@archlin/ui/components/sonner';
import { ArchlinMark } from '@archlin/ui/shell/logo-mark';
import { ChatCircleIcon, CheckIcon } from '@phosphor-icons/react/ssr';
import { useNavigate } from '@tanstack/react-router';
import { useId, useLayoutEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { CaptureLink } from '~/components/inbox/capture-link';
import { InboxFileList } from '~/components/inbox/inbox-file-list';
import { messages } from '~/i18n/id';
import { rememberSourceLabel } from '~/lib/capture-device';
import { messageForError } from '~/lib/client-errors';
import { formatSaveDuration } from '~/lib/format-duration';
import { firstMessageMeta, formatSentTime, messageBody } from '~/lib/inbox-time';
import { notifyInboxChanged } from '~/lib/inbox-sync';
import { AppError } from '~/server/errors';
import { updateCaptureSourceFn } from '~/server/functions/capture';
import { SourceField } from './source-field';
import { useSourceSuggestions } from './use-source-suggestions';

const copy = messages.capture.done;
const ACTION = 'w-full max-sm:h-[52px] max-sm:text-ui';

export function ShareConfirmation({ item: initial, ms }: { item: InboxItemView; ms: number | undefined }) {
  const fieldId = useId();
  const navigate = useNavigate();
  const { suggestions, deviceLast } = useSourceSuggestions();
  const [item, setItem] = useState(initial);
  const [typed, setTyped] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);

  const triaged = item.status === 'triaged';
  const value = typed ?? item.sourceLabel ?? deviceLast ?? '';
  const changed = visibleText(value) !== (item.sourceLabel ?? '');
  const fromDevice = typed === null && value !== '' && value === deviceLast;

  async function save(event: FormEvent): Promise<void> {
    event.preventDefault();
    if (saving || !changed || triaged) return;
    const label = visibleText(value) === '' ? null : visibleText(value);
    setSaving(true);
    setFailed(false);
    try {
      const next = await updateCaptureSourceFn({ data: { inboxItemId: item.id, sourceLabel: label } });
      setItem(next);
      // Kept as typed text, so a cleared label is not refilled from the device's older one.
      setTyped(next.sourceLabel ?? '');
      // The next share on this device starts with this label; a store that refuses writes only loses that convenience.
      void rememberSourceLabel(label).catch(() => undefined);
      notifyInboxChanged();
      toast(copy.saved);
    } catch (error) {
      if (messageForError(error).kind === 'redirect_login') {
        await navigate({ to: '/login' });
        return;
      }
      if (error instanceof AppError && error.code === 'inbox_item_triaged') {
        setItem((current) => ({ ...current, status: 'triaged' }));
      } else {
        setFailed(true);
      }
    } finally {
      setSaving(false);
    }
  }

  return (
    <main className="mx-auto flex min-h-dvh w-full max-w-[560px] flex-col px-6 pt-6 pb-[calc(24px+env(safe-area-inset-bottom))]">
      <p className="flex items-center justify-center gap-2 font-mono text-micro tracking-[0.4px] text-fg-muted uppercase">
        <ArchlinMark className="h-4 w-4 text-fg" />
        {messages.capture.queued.appLine}
      </p>
      <div className="flex flex-1 flex-col gap-5 pt-10">
        <span className="flex size-12 items-center justify-center rounded-pill bg-surface-raised">
          <CheckIcon aria-hidden="true" size={22} className="text-success" />
        </span>
        <div className="flex flex-col gap-2">
          <h1 className="text-h3 text-fg">
            {copy.heading}
            {ms === undefined ? null : <span className="text-fg-muted"> · {formatSaveDuration(ms)}</span>}
          </h1>
          <p className="text-small text-fg-muted">{copy.reassurance}</p>
        </div>
        <SharedMessage item={item} />
        <form id={`${fieldId}-form`} onSubmit={(event) => void save(event)} className="flex flex-col gap-3">
          <SourceField
            id={fieldId}
            label={messages.capture.source.label}
            value={value}
            onChange={setTyped}
            suggestions={suggestions}
            disabled={triaged}
            helper={fromDevice ? copy.deviceLabel : undefined}
          />
          {triaged ? <p className="text-small text-fg-muted">{copy.triaged}</p> : null}
          {failed ? <InlineStatus variant="danger">{copy.saveFailed}</InlineStatus> : null}
        </form>
      </div>
      <div className="flex flex-col gap-2.5 pt-6">
        <Button type="submit" form={`${fieldId}-form`} className={ACTION} disabled={!changed || triaged} loading={saving}>
          {copy.save}
        </Button>
        <Button variant="secondary" asChild className={ACTION}>
          <a href={`/inbox?item=${item.id}`}>{copy.openInbox}</a>
        </Button>
      </div>
    </main>
  );
}

function SharedMessage({ item }: { item: InboxItemView }) {
  const meta = firstMessageMeta(item.parsed);
  const text = messageBody(item.rawText, item.parsed);
  if (text === '' && item.url === null && item.files.length === 0) return null;
  return (
    <div className="flex min-w-0 flex-col gap-3 rounded-xl bg-surface p-4">
      {meta === null ? null : (
        <p className="flex min-w-0 items-center gap-2 font-mono text-micro tracking-[0.4px] text-fg-muted uppercase">
          <ChatCircleIcon aria-hidden="true" size={14} className="shrink-0" />
          <span className="flex min-w-0">
            <span className="truncate">{meta.sender}</span>
            {meta.sentAt === null ? null : <span className="shrink-0 whitespace-pre"> · {formatSentTime(meta.sentAt)}</span>}
          </span>
        </p>
      )}
      {text === '' ? null : <ClampedText text={text} />}
      {item.url === null ? null : <CaptureLink url={item.url} />}
      <InboxFileList files={item.files} />
    </div>
  );
}

function ClampedText({ text }: { text: string }) {
  const ref = useRef<HTMLParagraphElement>(null);
  const [expanded, setExpanded] = useState(false);
  const [clipped, setClipped] = useState(false);

  useLayoutEffect(() => {
    const element = ref.current;
    if (element === null || expanded) return;
    setClipped(element.scrollHeight > element.clientHeight + 1);
  }, [text, expanded]);

  return (
    <div className="flex min-w-0 flex-col items-start gap-1">
      <p ref={ref} className={`capture-text w-full text-body whitespace-pre-wrap text-fg-secondary ${expanded ? '' : 'line-clamp-8'}`}>
        {text}
      </p>
      {clipped && !expanded ? (
        <Button variant="ghost" className="-ml-3 [@media(pointer:coarse)]:h-11" onClick={() => setExpanded(true)}>
          {copy.showAll}
        </Button>
      ) : null}
    </div>
  );
}
