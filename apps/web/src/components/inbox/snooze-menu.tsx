import type { SnoozeInput } from '@archlin/platform/contracts';
import { Button } from '@archlin/ui/components/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@archlin/ui/components/dialog';
import { DropdownMenuItem } from '@archlin/ui/components/dropdown-menu';
import { Input } from '@archlin/ui/components/input';
import { Label } from '@archlin/ui/components/label';
import { AlarmIcon, CalendarBlankIcon, CalendarDotsIcon } from '@phosphor-icons/react/ssr';
import { useId, useState } from 'react';
import type { FormEvent } from 'react';
import { messages } from '~/i18n/id';
import { dayAfter } from '~/lib/inbox-time';
import { useReturnFocus } from '~/lib/use-return-focus';

const copy = messages.inbox.snooze;
export const MENU_TOUCH = '[@media(pointer:coarse)]:h-11';

type WithoutItem<T> = T extends unknown ? Omit<T, 'inboxItemId'> : never;
export type SnoozeChoice = WithoutItem<SnoozeInput>;

// The three snooze choices, shared by the desktop "Tunda" menu and the phone "Lainnya" menu.
export function SnoozeItems({
  inMenu,
  onSnooze,
  onPickDate,
}: {
  inMenu: boolean;
  onSnooze(choice: SnoozeChoice): void;
  onPickDate(): void;
}) {
  const text = inMenu ? copy.phone : copy;
  return (
    <>
      <DropdownMenuItem className={MENU_TOUCH} onSelect={() => onSnooze({ preset: 'tomorrow' })}>
        <AlarmIcon aria-hidden="true" />
        {text.tomorrow}
      </DropdownMenuItem>
      <DropdownMenuItem className={MENU_TOUCH} onSelect={() => onSnooze({ preset: 'next_monday' })}>
        <CalendarBlankIcon aria-hidden="true" />
        {text.nextMonday}
      </DropdownMenuItem>
      <DropdownMenuItem className={MENU_TOUCH} onSelect={onPickDate}>
        <CalendarDotsIcon aria-hidden="true" />
        {text.pickDate}
      </DropdownMenuItem>
    </>
  );
}

export function SnoozeDateDialog({
  open,
  timeZone,
  onClose,
  onSnooze,
}: {
  open: boolean;
  timeZone: string;
  onClose(): void;
  onSnooze(choice: SnoozeChoice): void;
}) {
  const focus = useReturnFocus();
  return (
    <Dialog open={open} onOpenChange={(next) => (next ? undefined : onClose())}>
      <DialogContent {...focus}>
        {open ? <SnoozeDateForm timeZone={timeZone} onClose={onClose} onSnooze={onSnooze} /> : null}
      </DialogContent>
    </Dialog>
  );
}

function SnoozeDateForm({ timeZone, onClose, onSnooze }: { timeZone: string; onClose(): void; onSnooze(choice: SnoozeChoice): void }) {
  const id = useId();
  const earliest = dayAfter(new Date(), timeZone);
  const [date, setDate] = useState('');
  const valid = date >= earliest;

  function submit(event: FormEvent): void {
    event.preventDefault();
    if (!valid) return;
    onClose();
    onSnooze({ date });
  }

  return (
    <form onSubmit={submit} className="grid gap-5">
      <DialogHeader>
        <DialogTitle>{copy.title}</DialogTitle>
        <DialogDescription>{copy.zone(timeZone)}</DialogDescription>
      </DialogHeader>
      <div className="flex flex-col gap-2">
        <Label htmlFor={id}>{copy.date}</Label>
        <Input id={id} type="date" min={earliest} value={date} onChange={(event) => setDate(event.target.value)} className="[@media(pointer:coarse)]:h-11" />
      </div>
      <DialogFooter>
        <Button variant="outline" onClick={onClose}>
          {messages.common.cancel}
        </Button>
        <Button type="submit" disabled={!valid}>
          {copy.confirm}
        </Button>
      </DialogFooter>
    </form>
  );
}
