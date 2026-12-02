import { Button } from '@archlin/ui/components/button';
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@archlin/ui/components/dialog';
import { toast } from '@archlin/ui/components/sonner';
import { useState } from 'react';
import { messages } from '~/i18n/id';
import { messageForError } from '~/lib/client-errors';
import { reindexAllFn } from '~/server/functions/status';

const copy = messages.systemStatus.search;

interface ReindexDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onQueued: () => Promise<void>;
  onUnauthorized: () => void;
}

export function ReindexDialog({ open, onOpenChange, onQueued, onUnauthorized }: ReindexDialogProps) {
  const [pending, setPending] = useState(false);

  async function handleConfirm(): Promise<void> {
    setPending(true);
    try {
      const { documents } = await reindexAllFn({ data: {} });
      onOpenChange(false);
      toast(copy.reindexQueued(documents));
      await onQueued();
    } catch (error) {
      const presentation = messageForError(error);
      if (presentation.kind === 'redirect_login') onUnauthorized();
      else if (presentation.kind === 'toast') toast.error(presentation.text);
    } finally {
      setPending(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={(next) => (pending ? undefined : onOpenChange(next))}>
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
