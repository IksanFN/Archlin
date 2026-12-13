import { Button } from '@archlin/ui/components/button';
import { Dialog, DialogClose, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@archlin/ui/components/dialog';
import { FormField } from '@archlin/ui/components/form-field';
import { Input } from '@archlin/ui/components/input';
import { toast } from '@archlin/ui/components/sonner';
import { useState } from 'react';
import type { FormEvent, RefObject } from 'react';
import { messages } from '~/i18n/id';
import { messageForError } from '~/lib/client-errors';
import { timeZoneLabel } from '~/lib/schedule-summary';
import { AppError } from '~/server/errors';

const copy = messages.reminders;

export interface OnceValue {
  date: string;
  time: string | null;
}

export function OnceDialog({
  open,
  onOpenChange,
  today,
  timezone,
  initial,
  returnFocus,
  onSubmit,
}: {
  open: boolean;
  onOpenChange(open: boolean): void;
  today: string;
  timezone: string;
  initial: OnceValue;
  returnFocus: RefObject<HTMLElement | null>;
  // Throws when the server refuses, so the dialog can say why under the date.
  onSubmit(value: OnceValue): Promise<void>;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        aria-describedby={undefined}
        // The menu item that opened this is gone, so focus goes back to the bell.
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          returnFocus.current?.focus();
        }}
      >
        <DialogHeader>
          <DialogTitle>{copy.dialogTitle}</DialogTitle>
        </DialogHeader>
        <OnceForm today={today} timezone={timezone} initial={initial} onSubmit={onSubmit} onDone={() => onOpenChange(false)} />
      </DialogContent>
    </Dialog>
  );
}

// Its own component, so every opening starts from the current reminder and no old error.
function OnceForm({
  today,
  timezone,
  initial,
  onSubmit,
  onDone,
}: {
  today: string;
  timezone: string;
  initial: OnceValue;
  onSubmit(value: OnceValue): Promise<void>;
  onDone(): void;
}) {
  const [date, setDate] = useState(initial.date);
  const [time, setTime] = useState(initial.time ?? '');
  const [error, setError] = useState<string>();
  const [attempt, setAttempt] = useState(0);
  const [saving, setSaving] = useState(false);

  function refuse(message: string): void {
    setError(message);
    setAttempt((current) => current + 1);
  }

  async function submit(event: FormEvent): Promise<void> {
    event.preventDefault();
    if (saving) return;
    // An incomplete date reads as empty from a date input.
    if (date === '') return refuse(copy.dateRequired);
    setSaving(true);
    try {
      await onSubmit({ date, time: time === '' ? null : time });
      onDone();
    } catch (caught) {
      const shown = messageForError(caught);
      if (caught instanceof AppError && caught.code.startsWith('reminder_date') && shown.kind === 'toast') refuse(shown.text);
      else if (shown.kind === 'field' && shown.fields.date !== undefined) refuse(shown.fields.date);
      else if (shown.kind === 'toast') toast.error(shown.text);
      else toast.error(messages.errors.invalidField);
    } finally {
      setSaving(false);
    }
  }

  return (
    <form noValidate onSubmit={(event) => void submit(event)} className="grid gap-4">
      <FormField label={copy.date} error={error} invalidAttempt={attempt}>
        {(control) => (
          <Input
            {...control}
            type="date"
            min={today}
            value={date}
            onChange={(event) => {
              setDate(event.target.value);
              setError(undefined);
            }}
            className="[@media(pointer:coarse)]:h-11"
          />
        )}
      </FormField>
      <FormField label={copy.time}>
        {(control) => (
          <Input {...control} type="time" value={time} onChange={(event) => setTime(event.target.value)} className="[@media(pointer:coarse)]:h-11" />
        )}
      </FormField>
      <p className="text-small text-fg-muted">{copy.zoneHint(timeZoneLabel(timezone, new Date()))}</p>
      <DialogFooter>
        <DialogClose asChild>
          <Button variant="outline">{messages.common.cancel}</Button>
        </DialogClose>
        <Button type="submit" loading={saving}>
          {copy.save}
        </Button>
      </DialogFooter>
    </form>
  );
}
