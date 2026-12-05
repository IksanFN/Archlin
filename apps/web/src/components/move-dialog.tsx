import { Button } from '@archlin/ui/components/button';
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@archlin/ui/components/dialog';
import { InlineStatus } from '@archlin/ui/components/inline-status';
import { NativeSelect } from '@archlin/ui/components/native-select';
import type { SpaceSummary } from '@archlin/platform/contracts';
import { useState } from 'react';
import type { FormEvent } from 'react';
import { PageTreePicker } from '~/components/page-tree-picker';
import { messages } from '~/i18n/id';
import { AppError } from '~/server/errors';
import { moveEntityFn, treeChildrenFn } from '~/server/functions/tree';

export interface MoveEntity {
  id: string;
  title: string;
  spaceId: string;
  parentId: string | null;
}

function treeError(error: unknown): string {
  if (error instanceof AppError && error.code in messages.tree.errors) {
    return messages.tree.errors[error.code as keyof typeof messages.tree.errors];
  }
  return error instanceof AppError ? error.message : messages.errors.offline;
}

function MoveDialogForm({
  entity,
  spaces,
  onMoved,
  onOpenChange,
}: {
  entity: MoveEntity;
  spaces: readonly SpaceSummary[];
  onMoved: (dest: { spaceId: string; parentId: string | null; listingParentId: string | null }) => void;
  onOpenChange: (open: boolean) => void;
}) {
  const [spaceId, setSpaceId] = useState(entity.spaceId);
  const [parentId, setParentId] = useState<string | null>(null);
  const [listingParentId, setListingParentId] = useState<string | null>(null);
  const [placement, setPlacement] = useState<'last' | 'first'>('last');
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  const title = entity.title === '' ? messages.tree.untitled : entity.title;

  async function submit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (pending) return;
    setPending(true);
    setError(null);
    try {
      const siblings = await treeChildrenFn({ data: { spaceId, parentId } });
      const first = siblings.find((row) => row.id !== entity.id);
      await moveEntityFn({
        data: {
          entityId: entity.id,
          targetSpaceId: spaceId,
          newParentId: parentId,
          beforeId: placement === 'first' ? (first?.id ?? null) : null,
          afterId: null,
        },
      });
      onMoved({ spaceId, parentId, listingParentId });
      onOpenChange(false);
    } catch (err) {
      setError(treeError(err));
    } finally {
      setPending(false);
    }
  }

  return (
        <form onSubmit={(event) => void submit(event)} className="grid gap-5">
          <DialogHeader>
            <DialogTitle>{messages.move.title(title)}</DialogTitle>
          </DialogHeader>
          <label className="flex flex-col gap-2">
            <span className="text-small font-medium text-fg">{messages.move.space}</span>
            <NativeSelect
              value={spaceId}
              onChange={(event) => {
                setSpaceId(event.target.value);
                setParentId(null);
                setListingParentId(null);
              }}
            >
              {spaces.map((space) => (
                <option key={space.id} value={space.id}>
                  {space.name}
                </option>
              ))}
            </NativeSelect>
          </label>
          <PageTreePicker
            key={spaceId}
            spaceId={spaceId}
            selectedId={parentId}
            excludeId={entity.id}
            label={messages.tree.label}
            rootLabel={messages.move.root}
            onSelect={(id, listing) => {
              setParentId(id);
              setListingParentId(listing);
            }}
          />
          <fieldset className="flex flex-col gap-2">
            <label className="flex items-center gap-2 text-small text-fg-secondary">
              <input
                type="radio"
                name="move-placement"
                checked={placement === 'last'}
                onChange={() => setPlacement('last')}
              />
              {messages.move.atEnd}
            </label>
            <label className="flex items-center gap-2 text-small text-fg-secondary">
              <input
                type="radio"
                name="move-placement"
                checked={placement === 'first'}
                onChange={() => setPlacement('first')}
              />
              {messages.move.atStart}
            </label>
          </fieldset>
          {error === null ? null : <InlineStatus variant="danger">{error}</InlineStatus>}
          <DialogFooter>
            <DialogClose asChild>
              <Button variant="outline">{messages.common.cancel}</Button>
            </DialogClose>
            <Button type="submit" loading={pending}>
              {messages.move.submit}
            </Button>
          </DialogFooter>
        </form>
  );
}

export function MoveDialog({
  entity,
  spaces,
  onMoved,
  onOpenChange,
}: {
  entity: MoveEntity | null;
  spaces: readonly SpaceSummary[];
  onMoved: (dest: { spaceId: string; parentId: string | null; listingParentId: string | null }) => void;
  onOpenChange: (open: boolean) => void;
}) {
  return (
    <Dialog open={entity !== null} onOpenChange={onOpenChange}>
      <DialogContent>
        {entity === null ? null : (
          <MoveDialogForm key={entity.id} entity={entity} spaces={spaces} onMoved={onMoved} onOpenChange={onOpenChange} />
        )}
      </DialogContent>
    </Dialog>
  );
}
