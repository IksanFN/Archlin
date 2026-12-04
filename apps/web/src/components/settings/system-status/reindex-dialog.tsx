import { Button } from '@archlin/ui/components/button';
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@archlin/ui/components/dialog';
import { toast } from '@archlin/ui/components/sonner';
import { useState } from 'react';
import { messages } from '~/i18n/id';
import { messageForError } from '~/lib/client-errors';
import { reindexAllFn } from '~/server/functions/status';

const copy = messages.systemStatus.search;

interface ReindexDialogProps {
  onQueued: () => Promise<void>;
  onUnauthorized: () => void;
  onBusyChange: (busy: boolean) => void;
}

export function ReindexDialog({ onQueued, onUnauthorized, onBusyChange }: ReindexDialogProps) {
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState(false);

  async function handleConfirm(): Promise<void> {
    setPending(true);
    onBusyChange(true);
    try {
      const { documents } = await reindexAllFn({ data: {} });
      setOpen(false);
      toast(copy.reindexQueued(documents));
      await onQueued();
    } catch (error) {
      const presentation = messageForError(error);
      if (presentation.kind === 'redirect_login') onUnauthorized();
      else if (presentation.kind === 'toast') toast.error(presentation.text);
      else toast.error(Object.values(presentation.fields)[0] ?? messages.errors.invalidField);
    } finally {
      setPending(false);
      onBusyChange(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={(next) => (pending ? undefined : setOpen(next))}>
      <DialogTrigger asChild>
        <Button variant="secondary" className="[@media(pointer:coarse)]:min-h-11">
          {copy.reindex}
        </Button>
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{copy.reindexTitle}</DialogTitle>
          <DialogDescription>{copy.reindexBody}</DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <DialogClose asChild>
            <Button variant="outline" disabled={pending}>
              {messages.common.cancel}
            </Button>
          </DialogClose>
          <Button variant="primary" loading={pending} onClick={() => void handleConfirm()}>
            {copy.reindexConfirm}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
