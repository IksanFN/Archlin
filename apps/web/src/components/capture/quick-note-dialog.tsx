import { CAPTURE_TEXT_MAX_CHARS, captureUrlSchema, exceedsCodePoints, visibleText } from '@archlin/platform/contracts';
import { Button } from '@archlin/ui/components/button';
import { Dialog, DialogClose, DialogContent, DialogTitle } from '@archlin/ui/components/dialog';
import { InlineStatus } from '@archlin/ui/components/inline-status';
import { Input } from '@archlin/ui/components/input';
import { Kbd } from '@archlin/ui/components/kbd';
import { Label } from '@archlin/ui/components/label';
import { Textarea } from '@archlin/ui/components/textarea';
import { LinkIcon, PencilSimpleLineIcon, TrayIcon, WarningIcon, XIcon } from '@phosphor-icons/react/ssr';
import { useId, useRef, useState } from 'react';
import type { FormEvent, KeyboardEvent, RefObject } from 'react';
import { messages } from '~/i18n/id';
import { rememberSourceLabel } from '~/lib/capture-device';
import { messageForError } from '~/lib/client-errors';
import { useIsMac } from '~/lib/platform';
import { readQuickNoteDraft } from '~/lib/quick-note-draft';
import type { QuickNoteDraft } from '~/lib/quick-note-draft';
import { AppError } from '~/server/errors';
import { quickCaptureFn, updateCaptureSourceFn } from '~/server/functions/capture';
import { SourceField } from './source-field';
import { useSourceSuggestions } from './use-source-suggestions';

const copy = messages.capture.quickNote;
const NO_MOTION = 'transition-none data-[state=open]:animate-none data-[state=closed]:animate-none';

export interface QuickNoteDialogProps {
  // One id per opening, null while closed.
  captureId: string | null;
  triggerRef: RefObject<HTMLElement | null>;
  onClose(): void;
  onSaved(): void;
  onSessionLost(draft: QuickNoteDraft): void;
}

// Opened many times a day, often from the keyboard, so it does not animate (M51).
export function QuickNoteDialog({ captureId, triggerRef, onClose, onSaved, onSessionLost }: QuickNoteDialogProps) {
  const textRef = useRef<HTMLTextAreaElement>(null);
  const savingRef = useRef(false);

  return (
    <Dialog
      open={captureId !== null}
      // Closing while a save is in flight would drop the text if that save then failed.
      onOpenChange={(next) => {
        if (!next && !savingRef.current) onClose();
      }}
    >
      <DialogContent
        aria-describedby={undefined}
        overlayClassName={NO_MOTION}
        // Anchored from the top so the suggestion list grows downward without moving the fields above it.
        className={`top-[12dvh] max-h-[calc(88dvh-16px)] w-[560px] translate-y-0 gap-0 p-0 ${NO_MOTION}`}
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          textRef.current?.focus();
        }}
        onCloseAutoFocus={(event) => {
          // Radix restores focus only to a DialogTrigger; this one opens from a shortcut or two different buttons.
          event.preventDefault();
          triggerRef.current?.focus();
          triggerRef.current = null;
        }}
        onEscapeKeyDown={(event) => {
          // An open suggestion list takes the first Escape.
          if (event.target instanceof Element && event.target.getAttribute('aria-expanded') === 'true') event.preventDefault();
        }}
      >
        {captureId === null ? null : (
          <QuickNoteForm
            key={captureId}
            captureId={captureId}
            textRef={textRef}
            savingRef={savingRef}
            onSaved={onSaved}
            onSessionLost={onSessionLost}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}

interface QuickNoteFormProps {
  captureId: string;
  textRef: RefObject<HTMLTextAreaElement | null>;
  savingRef: RefObject<boolean>;
  onSaved(): void;
  onSessionLost(draft: QuickNoteDraft): void;
}

function QuickNoteForm({ captureId, textRef, savingRef, onSaved, onSessionLost }: QuickNoteFormProps) {
  const baseId = useId();
  const textId = `${baseId}-text`;
  const urlId = `${baseId}-url`;
  const isMac = useIsMac();
  const { suggestions } = useSourceSuggestions();
  // A note interrupted by sign-in comes back under its first id, so one that did arrive is not stored twice.
  const [kept] = useState(readQuickNoteDraft);
  const captureIdRef = useRef(kept?.captureId ?? captureId);
  const urlRef = useRef<HTMLInputElement>(null);
  const [text, setText] = useState(kept?.text ?? '');
  const [source, setSource] = useState(kept?.source ?? '');
  const [url, setUrl] = useState(kept?.url ?? '');
  const [urlInvalid, setUrlInvalid] = useState(false);
  const [saving, setSaving] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);

  const tooLong = exceedsCodePoints(text, CAPTURE_TEXT_MAX_CHARS);
  const canSave = !tooLong && (visibleText(text) !== '' || url.trim() !== '');

  function setBusy(busy: boolean): void {
    savingRef.current = busy;
    setSaving(busy);
  }

  async function save(): Promise<void> {
    if (savingRef.current || !canSave) return;
    const trimmedUrl = url.trim();
    if (trimmedUrl !== '' && !captureUrlSchema.safeParse(trimmedUrl).success) {
      setUrlInvalid(true);
      urlRef.current?.focus();
      return;
    }
    const label = visibleText(source) === '' ? null : visibleText(source);
    setBusy(true);
    setFailure(null);
    try {
      const receipt = await quickCaptureFn({
        data: { clientCaptureId: captureIdRef.current, text, url: trimmedUrl === '' ? null : trimmedUrl, sourceLabel: label },
      });
      // A retry that found the first item kept its first label, which may have changed since.
      if (!receipt.created) await updateCaptureSourceFn({ data: { inboxItemId: receipt.inboxItemId, sourceLabel: label } });
    } catch (error) {
      setBusy(false);
      const shown = messageForError(error);
      if (shown.kind === 'redirect_login') {
        onSessionLost({ captureId: captureIdRef.current, text, source, url });
        return;
      }
      // The earlier attempt did reach the server, and the text has changed since: the next save is a new item.
      if (error instanceof AppError && error.code === 'capture_conflict') {
        captureIdRef.current = crypto.randomUUID();
        setFailure(copy.conflict);
        return;
      }
      // A rejection the owner can act on keeps its own message; a lost or broken server gets the retry line.
      const rejected = error instanceof AppError && error.status < 500 && shown.kind === 'toast';
      setFailure(rejected ? shown.text : copy.failed);
      return;
    }
    setBusy(false);
    // Saving without a label does not make this device forget the last one it used.
    if (label !== null) void rememberSourceLabel(label).catch(() => undefined);
    onSaved();
  }

  function handleSubmit(event: FormEvent): void {
    event.preventDefault();
    void save();
  }

  function handleKeyDown(event: KeyboardEvent<HTMLFormElement>): void {
    if (event.key !== 'Enter' || event.nativeEvent.isComposing || !(event.ctrlKey || event.metaKey)) return;
    event.preventDefault();
    void save();
  }

  return (
    <form noValidate onSubmit={handleSubmit} onKeyDown={handleKeyDown} className="flex min-w-0 flex-col">
      <div className="flex h-14 shrink-0 items-center justify-between gap-3 pr-3 pl-6">
        <DialogTitle className="flex items-center gap-2.5 text-body font-medium">
          <PencilSimpleLineIcon aria-hidden="true" size={18} className="text-fg-muted" />
          {copy.label}
        </DialogTitle>
        <DialogClose asChild>
          <Button variant="ghost" aria-label={copy.close} className="px-2 [@media(pointer:coarse)]:size-11">
            <Kbd className="hidden text-fg-secondary sm:inline-flex">Esc</Kbd>
            <XIcon aria-hidden="true" size={18} className="sm:hidden" />
          </Button>
        </DialogClose>
      </div>
      <div className="flex flex-col gap-4 px-6 pb-5">
        <div className="flex flex-col gap-2">
          <label htmlFor={textId} className="sr-only">
            {copy.text}
          </label>
          <Textarea
            ref={textRef}
            id={textId}
            value={text}
            placeholder={copy.textPlaceholder}
            aria-invalid={tooLong || undefined}
            aria-describedby={tooLong ? `${textId}-error` : undefined}
            onChange={(event) => setText(event.target.value)}
            className="capture-text max-h-[40dvh] min-h-[150px] resize-none text-body placeholder:text-fg-muted"
          />
          {tooLong ? <FieldError id={`${textId}-error`}>{copy.textTooLong}</FieldError> : null}
        </div>
        <div className="grid items-start gap-3 sm:grid-cols-2">
          <SourceField id={`${baseId}-source`} label={messages.capture.source.label} value={source} onChange={setSource} suggestions={suggestions} />
          <div className="flex min-w-0 flex-col gap-2">
            <Label htmlFor={urlId}>{copy.url}</Label>
            <Input
              ref={urlRef}
              id={urlId}
              inputMode="url"
              autoComplete="off"
              className="[@media(pointer:coarse)]:h-11"
              leadingIcon={<LinkIcon aria-hidden="true" />}
              placeholder={copy.urlPlaceholder}
              value={url}
              aria-invalid={urlInvalid || undefined}
              aria-describedby={urlInvalid ? `${urlId}-error` : undefined}
              onChange={(event) => {
                setUrl(event.target.value);
                setUrlInvalid(false);
              }}
            />
            {urlInvalid ? <FieldError id={`${urlId}-error`}>{copy.urlInvalid}</FieldError> : null}
          </div>
        </div>
        {failure === null ? null : <InlineStatus variant="danger">{failure}</InlineStatus>}
      </div>
      <div className="flex flex-wrap items-center gap-3 border-t border-line-subtle bg-overlay py-3 pr-4 pl-6">
        <TrayIcon aria-hidden="true" size={14} className="shrink-0 text-fg-muted" />
        <p className="min-w-0 flex-1 text-small text-fg-secondary">{copy.hint}</p>
        <Button type="submit" disabled={!canSave} loading={saving}>
          {copy.save}
          <span aria-hidden="true" className="hidden font-mono text-[11px] sm:inline">
            {isMac ? copy.saveShortcutMac : copy.saveShortcutWindows}
          </span>
        </Button>
      </div>
    </form>
  );
}

function FieldError({ id, children }: { id: string; children: string }) {
  return (
    <p id={id} role="alert" className="flex items-center gap-1.5 text-micro text-danger">
      <WarningIcon aria-hidden="true" size={14} className="shrink-0" />
      {children}
    </p>
  );
}
