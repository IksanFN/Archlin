import { addDays } from '@archlin/platform/contracts';
import type { ScheduleView, SetReminderInput } from '@archlin/platform/contracts';
import { Button } from '@archlin/ui/components/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@archlin/ui/components/dropdown-menu';
import { toast } from '@archlin/ui/components/sonner';
import { cn } from '@archlin/ui/lib/utils';
import { BellIcon, BellRingingIcon, CalendarBlankIcon } from '@phosphor-icons/react/ssr';
import { useRef, useState } from 'react';
import { messages } from '~/i18n/id';
import { notifyBriefingChanged } from '~/lib/briefing-sync';
import { messageForError } from '~/lib/client-errors';
import { fieldReminderLines, manualChoice } from '~/lib/schedule-summary';
import { pageSchedulesFn, setPageReminderFn } from '~/server/functions/reminders';
import { OnceDialog } from './once-dialog';
import type { OnceValue } from './once-dialog';

const copy = messages.reminders;

export function RemindMenu({
  entityId,
  schedules,
  fieldLabels,
  today,
  timezone,
  disabled,
  onChange,
}: {
  entityId: string;
  schedules: ScheduleView[];
  fieldLabels: Readonly<Record<string, string>>;
  today: string;
  timezone: string;
  disabled: boolean;
  onChange(schedules: ScheduleView[]): void;
}) {
  const [dialogOpen, setDialogOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  // Counts saves, so a reload that was already under way cannot put the older state back.
  const saves = useRef(0);
  const choice = manualChoice(schedules);
  const fromFields = fieldReminderLines(schedules, fieldLabels, today);
  const once = schedules.find((schedule) => schedule.origin === 'manual' && schedule.mode === 'once' && schedule.status === 'active');
  const initial: OnceValue = { date: once?.dueOn ?? addDays(today, 1), time: once?.remindAt ?? null };

  async function save(input: SetReminderInput): Promise<void> {
    const stored = await setPageReminderFn({ data: input });
    saves.current += 1;
    onChange(stored);
    notifyBriefingChanged();
    toast(copy.saved);
  }

  function report(error: unknown): void {
    const shown = messageForError(error);
    if (shown.kind === 'toast') toast.error(shown.text);
  }

  function choose(next: 'daily' | 'spaced' | 'none'): void {
    // Saving the current review again would put it back on the first rung of the ladder.
    if (next !== choice) void save({ entityId, choice: next }).catch(report);
  }

  // A date field saved since the page loaded may have added or moved a reminder.
  function refresh(open: boolean): void {
    if (!open) return;
    const seen = saves.current;
    void pageSchedulesFn({ data: { entityId } })
      .then((stored) => {
        if (saves.current === seen) onChange(stored);
      })
      .catch(report);
  }

  return (
    <>
      <DropdownMenu onOpenChange={refresh}>
        <DropdownMenuTrigger asChild>
          <Button
            ref={trigger}
            variant="icon"
            size="icon-sm"
            disabled={disabled}
            aria-label={copy.button}
            className={cn('bg-transparent hover:bg-overlay disabled:bg-transparent', choice !== 'none' && 'bg-selected hover:bg-selected')}
          >
            {choice === 'none' ? <BellIcon aria-hidden="true" size={18} /> : <BellRingingIcon aria-hidden="true" size={18} />}
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-64">
          <DropdownMenuLabel className="font-mono tracking-[0.04em] uppercase">{copy.menu}</DropdownMenuLabel>
          <DropdownMenuRadioGroup value={choice}>
            <DropdownMenuRadioItem value="daily" onSelect={() => choose('daily')}>
              {copy.daily}
            </DropdownMenuRadioItem>
            <DropdownMenuRadioItem value="spaced" onSelect={() => choose('spaced')}>
              {copy.spaced}
            </DropdownMenuRadioItem>
            <DropdownMenuRadioItem value="once" onSelect={() => setDialogOpen(true)}>
              {copy.once}
            </DropdownMenuRadioItem>
            <DropdownMenuRadioItem value="none" onSelect={() => choose('none')}>
              {copy.none}
            </DropdownMenuRadioItem>
          </DropdownMenuRadioGroup>
          {fromFields.length === 0 ? null : (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuGroup>
                <DropdownMenuLabel className="font-mono tracking-[0.04em] uppercase">{copy.fromField}</DropdownMenuLabel>
                {fromFields.map((line) => (
                  // Read-only: the field on the page is where this one changes.
                  <DropdownMenuItem key={line} disabled className="h-auto min-h-9 py-1.5 data-[disabled]:text-fg-secondary">
                    <CalendarBlankIcon aria-hidden="true" size={16} />
                    <span className="min-w-0 break-words">{line}</span>
                  </DropdownMenuItem>
                ))}
              </DropdownMenuGroup>
            </>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
      <OnceDialog
        open={dialogOpen}
        onOpenChange={setDialogOpen}
        today={today}
        timezone={timezone}
        initial={initial}
        returnFocus={trigger}
        onSubmit={({ date, time }) => save({ entityId, choice: 'once', date, time })}
      />
    </>
  );
}
