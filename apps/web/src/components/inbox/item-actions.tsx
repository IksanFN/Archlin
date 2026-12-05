import type { InboxItemView } from '@archlin/platform/contracts';
import { Button } from '@archlin/ui/components/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@archlin/ui/components/dropdown-menu';
import { CaretDownIcon, FilePlusIcon, TrashIcon } from '@phosphor-icons/react/ssr';
import { useState } from 'react';
import { messages } from '~/i18n/id';
import { MENU_TOUCH, SnoozeDateDialog, SnoozeItems } from './snooze-menu';
import type { SnoozeChoice } from './snooze-menu';

const copy = messages.inbox;
const GHOST_TOUCH = '[@media(pointer:coarse)]:h-11';

export interface ItemActionsProps {
  item: InboxItemView;
  // Narrow screens get a sticky bar with one menu; wide ones lay the actions out in a row.
  layout: 'row' | 'bar';
  busy: boolean;
  timeZone: string;
  onSnooze(choice: SnoozeChoice): void;
  onDiscard(): void;
  onRestore(): void;
  onCreate(): void;
  onPickPage(): void;
}

export function ItemActions({ item, layout, busy, timeZone, onSnooze, onDiscard, onRestore, onCreate, onPickPage }: ItemActionsProps) {
  const [pickingDate, setPickingDate] = useState(false);
  const bar = layout === 'bar';
  if (item.status === 'triaged') return null;

  const content =
    item.status === 'discarded' ? (
      <Button disabled={busy} onClick={onRestore} className={bar ? 'flex-1 max-sm:h-[52px]' : undefined}>
        {copy.restore}
      </Button>
    ) : bar ? (
      <>
        <Button disabled={busy} onClick={onCreate} className="flex-1 max-sm:h-[52px]">
          {copy.triage.newPage}
        </Button>
        <DropdownMenu modal={false}>
          <DropdownMenuTrigger asChild>
            <Button variant="secondary" disabled={busy} className="max-sm:h-[52px]">
              {copy.more}
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" side="top" className="w-72 max-w-[calc(100vw-32px)]">
            <DropdownMenuItem className={MENU_TOUCH} onSelect={onPickPage}>
              <FilePlusIcon aria-hidden="true" />
              {copy.triage.append}
            </DropdownMenuItem>
            <SnoozeItems inMenu onSnooze={onSnooze} onPickDate={() => setPickingDate(true)} />
            <DropdownMenuItem className={`${MENU_TOUCH} text-danger data-[highlighted]:text-danger`} onSelect={onDiscard}>
              <TrashIcon aria-hidden="true" />
              {copy.discard}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </>
    ) : (
      <>
        <Button disabled={busy} onClick={onCreate}>
          {copy.triage.newPage}
        </Button>
        <Button variant="secondary" disabled={busy} onClick={onPickPage}>
          {copy.triage.append}
        </Button>
        <DropdownMenu modal={false}>
          <DropdownMenuTrigger asChild>
            <Button variant="ghost" disabled={busy} className={GHOST_TOUCH}>
              {copy.snooze.label}
              <CaretDownIcon aria-hidden="true" size={14} />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start">
            <SnoozeItems inMenu={false} onSnooze={onSnooze} onPickDate={() => setPickingDate(true)} />
          </DropdownMenuContent>
        </DropdownMenu>
        <Button variant="ghost" disabled={busy} onClick={onDiscard} className={GHOST_TOUCH}>
          {copy.discard}
        </Button>
      </>
    );

  return (
    <>
      {bar ? (
        <div
          role="group"
          aria-label={copy.actions}
          data-slot="bottom-bar"
          className="sticky bottom-0 z-20 flex items-center gap-2 border-t border-line-subtle bg-surface px-4 pt-3 pb-[calc(12px+env(safe-area-inset-bottom))]"
        >
          {content}
        </div>
      ) : (
        <div role="group" aria-label={copy.actions} className="flex flex-wrap items-center gap-2">
          {content}
        </div>
      )}
      <SnoozeDateDialog open={pickingDate} timeZone={timeZone} onClose={() => setPickingDate(false)} onSnooze={onSnooze} />
    </>
  );
}
