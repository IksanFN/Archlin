import { KB_NEW_PAGE_TARGET } from '@archlin/modules-knowledge/shared';
import type { NoteTypeSummary } from '@archlin/modules-knowledge/shared';
import type { InboxItemView, SpaceSummary, TriageResult } from '@archlin/platform/contracts';
import { Button } from '@archlin/ui/components/button';
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@archlin/ui/components/dialog';
import { FormField } from '@archlin/ui/components/form-field';
import { InlineStatus } from '@archlin/ui/components/inline-status';
import { Input } from '@archlin/ui/components/input';
import { NativeSelect } from '@archlin/ui/components/native-select';
import { Skeleton } from '@archlin/ui/components/skeleton';
import { useCallback, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { readLastNoteType, writeLastNoteType } from '~/components/new-page-menu';
import { PageTreePicker } from '~/components/page-tree-picker';
import { messages } from '~/i18n/id';
import { suggestTitle } from '~/lib/capture-title';
import { messageForError } from '~/lib/client-errors';
import { useAsyncData } from '~/lib/use-async-data';
import { useReturnFocus } from '~/lib/use-return-focus';
import { AppError } from '~/server/errors';
import { triageInboxItemFn } from '~/server/functions/capture';
import { noteTypesFn } from '~/server/functions/note-types';
import { listSpacesFn } from '~/server/functions/spaces';

const copy = messages.inbox.triage;
const LAST_SPACE_KEY = 'archlin.capture.lastSpace';
const FIELD_TOUCH = '[@media(pointer:coarse)]:h-11';

function readLastSpace(): string | null {
  try {
    return window.localStorage.getItem(LAST_SPACE_KEY);
  } catch {
    return null;
  }
}

function writeLastSpace(id: string): void {
  try {
    window.localStorage.setItem(LAST_SPACE_KEY, id);
  } catch {
    // Only the next default is lost when storage refuses writes.
  }
}

export interface TriageDialogProps {
  item: InboxItemView | null;
  onClose(): void;
  onDone(result: TriageResult): void;
  // The item changed elsewhere or the session ended: the screen decides what to show.
  onFailure(error: unknown): void;
}

// An item that moved on elsewhere cannot be saved from this dialog, whatever is typed.
export function isStaleItem(error: unknown): boolean {
  if (messageForError(error).kind === 'redirect_login') return true;
  return error instanceof AppError && error.code.startsWith('inbox_item_');
}

export function TriageNewPageDialog({ item, onClose, onDone, onFailure }: TriageDialogProps) {
  const focus = useReturnFocus();
  return (
    <Dialog open={item !== null} onOpenChange={(next) => (next ? undefined : onClose())}>
      <DialogContent {...focus}>
        <DialogHeader>
          <DialogTitle>{copy.newPage}</DialogTitle>
          <DialogDescription>{copy.newPageBody}</DialogDescription>
        </DialogHeader>
        {item === null ? null : <NewPageLoader key={item.id} item={item} onDone={onDone} onFailure={onFailure} />}
      </DialogContent>
    </Dialog>
  );
}

type FormProps = Pick<TriageDialogProps, 'onDone' | 'onFailure'> & { item: InboxItemView };

function NewPageLoader(props: FormProps) {
  const load = useCallback(
    () => Promise.all([listSpacesFn({ data: { includeArchived: false } }), noteTypesFn({ data: {} })]),
    [],
  );
  const { state, reload } = useAsyncData(load);

  if (state.status === 'loading') {
    return (
      <div aria-busy="true" className="flex flex-col gap-4">
        <Skeleton className="h-10" />
        <Skeleton className="h-28" />
        <Skeleton className="h-10" />
      </div>
    );
  }
  if (state.status === 'error') {
    return (
      <div className="flex flex-col items-start gap-3">
        <InlineStatus variant="danger">{copy.loadFailed}</InlineStatus>
        <Button variant="outline" onClick={reload}>
          {messages.inbox.retry}
        </Button>
      </div>
    );
  }
  const [spaces, types] = state.data;
  return <NewPageForm {...props} spaces={spaces} types={types} />;
}

function NewPageForm({ item, spaces, types, onDone, onFailure }: FormProps & { spaces: SpaceSummary[]; types: NoteTypeSummary[] }) {
  const [spaceId, setSpaceId] = useState(() => {
    const last = readLastSpace();
    return (spaces.find((space) => space.id === last) ?? spaces[0])?.id ?? '';
  });
  const [parentId, setParentId] = useState<string | null>(null);
  const [noteTypeId, setNoteTypeId] = useState(() => {
    const last = readLastNoteType();
    return (types.find((type) => type.id === last) ?? types.find((type) => type.key === 'quick_note') ?? types[0])?.id ?? '';
  });
  const [title, setTitle] = useState(() => {
    const said = item.parsed.format === 'whatsapp' ? (item.parsed.messages[0]?.text ?? item.rawText) : item.rawText;
    return suggestTitle(said, item.url);
  });
  const [titleError, setTitleError] = useState<string | undefined>(undefined);
  const [attempt, setAttempt] = useState(0);
  const [failure, setFailure] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const titleRef = useRef<HTMLInputElement>(null);

  function rejectTitle(message: string): void {
    setTitleError(message);
    setAttempt((current) => current + 1);
    titleRef.current?.focus();
  }

  async function submit(event: FormEvent): Promise<void> {
    event.preventDefault();
    if (pending) return;
    if (title.trim() === '') {
      rejectTitle(copy.titleRequired);
      return;
    }
    setPending(true);
    setFailure(null);
    try {
      const result = await triageInboxItemFn({
        data: { inboxItemId: item.id, targetId: KB_NEW_PAGE_TARGET, input: { spaceId, parentId, noteTypeId, title } },
      });
      writeLastSpace(spaceId);
      writeLastNoteType(noteTypeId);
      onDone(result);
    } catch (error) {
      setPending(false);
      if (isStaleItem(error)) {
        onFailure(error);
        return;
      }
      if (error instanceof AppError && error.code === 'invalid_capture_input' && hasTitleIssue(error.details)) {
        rejectTitle(messages.errors.invalidField);
        return;
      }
      const shown = messageForError(error);
      setFailure(shown.kind === 'toast' ? shown.text : messages.errors.invalidField);
    }
  }

  if (spaces.length === 0) return <InlineStatus variant="info">{copy.noSpaces}</InlineStatus>;

  return (
    <form noValidate onSubmit={(event) => void submit(event)} className="grid gap-4">
      <FormField label={copy.space}>
        {(control) => (
          <NativeSelect
            {...control}
            className={FIELD_TOUCH}
            value={spaceId}
            onChange={(event) => {
              setSpaceId(event.target.value);
              setParentId(null);
            }}
          >
            {spaces.map((space) => (
              <option key={space.id} value={space.id}>
                {space.name}
              </option>
            ))}
          </NativeSelect>
        )}
      </FormField>
      <div className="flex min-w-0 flex-col gap-2">
        <span className="text-small font-medium text-fg">{copy.parent}</span>
        <PageTreePicker
          key={spaceId}
          spaceId={spaceId}
          selectedId={parentId}
          label={copy.parent}
          rootLabel={copy.noParent}
          onSelect={(id) => setParentId(id)}
        />
      </div>
      <FormField label={copy.noteType}>
        {(control) => (
          <NativeSelect {...control} className={FIELD_TOUCH} value={noteTypeId} onChange={(event) => setNoteTypeId(event.target.value)}>
            {types.map((type) => (
              <option key={type.id} value={type.id}>
                {type.name}
              </option>
            ))}
          </NativeSelect>
        )}
      </FormField>
      <FormField label={copy.title} error={titleError} invalidAttempt={attempt}>
        {(control) => (
          <Input
            {...control}
            ref={titleRef}
            className={FIELD_TOUCH}
            maxLength={500}
            placeholder={copy.titlePlaceholder}
            value={title}
            onChange={(event) => {
              setTitle(event.target.value);
              setTitleError(undefined);
            }}
          />
        )}
      </FormField>
      {failure === null ? null : <InlineStatus variant="danger">{failure}</InlineStatus>}
      <DialogFooter>
        <DialogClose asChild>
          <Button variant="outline">{messages.common.cancel}</Button>
        </DialogClose>
        <Button type="submit" loading={pending}>
          {copy.create}
        </Button>
      </DialogFooter>
    </form>
  );
}

function hasTitleIssue(details: unknown): boolean {
  if (typeof details !== 'object' || details === null || !('issues' in details) || !Array.isArray(details.issues)) return false;
  return details.issues.some((issue) => typeof issue === 'object' && issue !== null && 'path' in issue && issue.path === 'title');
}
