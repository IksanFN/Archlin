import {
  CONTEXT_TRIGGERS_PER_ENTITY_MAX,
  exceedsCodePoints,
  firstCodePoints,
  KEYWORD_MAX_CHARS,
  KEYWORD_MIN_CHARS,
  TRIGGER_MESSAGE_MAX_CHARS,
} from '@archlin/platform/contracts';
import type { ContextTriggerView, SpaceSummary, TriggerType } from '@archlin/platform/contracts';
import { Badge } from '@archlin/ui/components/badge';
import { Button } from '@archlin/ui/components/button';
import { Dialog, DialogClose, DialogContent, DialogHeader, DialogTitle } from '@archlin/ui/components/dialog';
import { FormField } from '@archlin/ui/components/form-field';
import { InlineStatus } from '@archlin/ui/components/inline-status';
import { Input } from '@archlin/ui/components/input';
import { NativeSelect } from '@archlin/ui/components/native-select';
import { SegmentedControl } from '@archlin/ui/components/segmented-control';
import { Skeleton } from '@archlin/ui/components/skeleton';
import { toast } from '@archlin/ui/components/sonner';
import { Switch } from '@archlin/ui/components/switch';
import { Textarea } from '@archlin/ui/components/textarea';
import { cn } from '@archlin/ui/lib/utils';
import { FileTextIcon, FolderSimpleIcon, TagIcon, TextAaIcon, TrashIcon, XIcon } from '@phosphor-icons/react/ssr';
import { useCallback, useState } from 'react';
import type { FormEvent, RefObject } from 'react';
import { messages } from '~/i18n/id';
import { messageForError } from '~/lib/client-errors';
import { describeTrigger, triggerIconName } from '~/lib/trigger-labels';
import { useAsyncData } from '~/lib/use-async-data';
import { addTriggerFn, pageTriggersFn, removeTriggerFn } from '~/server/functions/context';
import { suggestPagesFn } from '~/server/functions/pages';
import { suggestTagsFn } from '~/server/functions/tags';
import { TargetPicker } from './target-picker';
import type { Target } from './target-picker';

const copy = messages.triggers;
const ICONS = { tag: TagIcon, folder: FolderSimpleIcon, file: FileTextIcon, text: TextAaIcon } as const;
const TYPES: readonly TriggerType[] = ['tag', 'entity', 'space', 'keyword'];

export function TriggerDialog({
  entityId,
  spaceId,
  spaces,
  open,
  onOpenChange,
  returnFocus,
}: {
  entityId: string;
  spaceId: string;
  spaces: readonly SpaceSummary[];
  open: boolean;
  onOpenChange(open: boolean): void;
  returnFocus: RefObject<HTMLElement | null>;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        aria-describedby={undefined}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          returnFocus.current?.focus();
        }}
        onEscapeKeyDown={(event) => {
          // An open suggestion list takes the first Escape.
          if (event.target instanceof Element && event.target.getAttribute('aria-expanded') === 'true') event.preventDefault();
        }}
        className="max-h-[calc(100dvh-2rem)] overflow-y-auto"
      >
        <DialogHeader className="flex-row items-start justify-between gap-3">
          <DialogTitle>{copy.title}</DialogTitle>
          <DialogClose asChild>
            <Button variant="icon" size="icon-sm" aria-label={copy.close} className="shrink-0 bg-transparent hover:bg-overlay">
              <XIcon aria-hidden="true" size={16} />
            </Button>
          </DialogClose>
        </DialogHeader>
        <TriggerEditor entityId={entityId} spaceId={spaceId} spaces={spaces} />
      </DialogContent>
    </Dialog>
  );
}

// Mounted only while the dialog is open, so it starts from the stored rules every time.
function TriggerEditor({ entityId, spaceId, spaces }: { entityId: string; spaceId: string; spaces: readonly SpaceSummary[] }) {
  const load = useCallback(() => pageTriggersFn({ data: { entityId } }), [entityId]);
  const { state, reload } = useAsyncData(load);

  if (state.status === 'loading') {
    return (
      <div aria-busy="true" className="flex flex-col gap-3">
        <Skeleton className="h-10" />
        <Skeleton className="h-10" />
      </div>
    );
  }
  if (state.status === 'error') {
    return (
      <div className="flex flex-col items-start gap-2">
        <InlineStatus variant="danger">{copy.loadFailed}</InlineStatus>
        <Button variant="outline" onClick={reload}>
          {messages.common.retry}
        </Button>
      </div>
    );
  }
  const rules = state.data;
  const full = rules.length >= CONTEXT_TRIGGERS_PER_ENTITY_MAX;
  return (
    <>
      {full ? <InlineStatus variant="attention">{copy.limit(CONTEXT_TRIGGERS_PER_ENTITY_MAX)}</InlineStatus> : null}
      <RuleList rules={rules} onChanged={reload} />
      <AddRuleForm entityId={entityId} spaceId={spaceId} spaces={spaces} disabled={full} onAdded={reload} />
    </>
  );
}

function RuleList({ rules, onChanged }: { rules: readonly ContextTriggerView[]; onChanged(): void }) {
  const [removing, setRemoving] = useState<string | null>(null);
  if (rules.length === 0) return <p className="text-small text-fg-muted">{copy.empty}</p>;

  async function remove(rule: ContextTriggerView): Promise<void> {
    setRemoving(rule.id);
    try {
      await removeTriggerFn({ data: { triggerId: rule.id } });
      toast(copy.removed);
    } catch (error) {
      const shown = messageForError(error);
      if (shown.kind === 'toast') toast.error(shown.text);
    } finally {
      setRemoving(null);
      // Also after a refusal, such as a rule removed in another tab.
      onChanged();
    }
  }

  return (
    <ul className="divide-y divide-line-subtle border-b border-line-subtle">
      {rules.map((rule) => {
        const Glyph = ICONS[triggerIconName(rule.type)];
        const sentence = describeTrigger(rule);
        return (
          <li key={rule.id} className="flex items-start gap-3 py-3">
            <Glyph aria-hidden="true" size={16} className="mt-0.5 shrink-0 text-fg-muted" />
            <div className="min-w-0 flex-1">
              <p className="text-small break-words text-fg">{sentence}</p>
              {/* Amber on its soft fill is under AA over the raised dialog in light mode, so the page colour goes under it. */}
              <span className={cn('mt-1.5 inline-flex rounded-pill', rule.severity === 'warning' && 'bg-bg')}>
                <Badge className={cn('uppercase', rule.severity === 'warning' && 'bg-attention-soft text-attention')}>
                  {rule.severity === 'warning' ? copy.warning : copy.info}
                </Badge>
              </span>
              {rule.message === null ? null : <p className="mt-1.5 text-small break-words text-fg-muted">{rule.message}</p>}
            </div>
            <Button
              variant="icon"
              size="icon-sm"
              aria-label={copy.remove(sentence)}
              disabled={removing !== null}
              onClick={() => void remove(rule)}
              className="shrink-0 bg-transparent hover:bg-overlay disabled:bg-transparent"
            >
              <TrashIcon aria-hidden="true" size={16} />
            </Button>
          </li>
        );
      })}
    </ul>
  );
}

function AddRuleForm({
  entityId,
  spaceId,
  spaces,
  disabled,
  onAdded,
}: {
  entityId: string;
  spaceId: string;
  spaces: readonly SpaceSummary[];
  disabled: boolean;
  onAdded(): void;
}) {
  const openSpaces = spaces.filter((space) => space.archivedAt === null);
  const [type, setType] = useState<TriggerType>('tag');
  const [tag, setTag] = useState<Target | null>(null);
  const [page, setPage] = useState<Target | null>(null);
  const [space, setSpace] = useState(spaceId);
  const [keyword, setKeyword] = useState('');
  const [warning, setWarning] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState<string>();
  const [attempt, setAttempt] = useState(0);
  const [saving, setSaving] = useState(false);

  const searchTags = useCallback(async (prefix: string): Promise<Target[]> => suggestTagsFn({ data: { prefix } }), []);
  const searchPages = useCallback(
    async (q: string): Promise<Target[]> =>
      (await suggestPagesFn({ data: { q, spaceId, excludeId: entityId } })).map((found) => ({
        id: found.entityId,
        name: found.title,
        detail: found.spaceName,
      })),
    [spaceId, entityId],
  );

  function refuse(text: string): void {
    setError(text);
    setAttempt((current) => current + 1);
  }

  // The value the server takes for the chosen kind, or the message that says what is missing.
  function chosenValue(): { value: string } | { missing: string } {
    if (type === 'tag') return tag === null ? { missing: copy.pickTag } : { value: tag.id };
    if (type === 'entity') return page === null ? { missing: copy.pickPage } : { value: page.id };
    if (type === 'space') return openSpaces.some((row) => row.id === space) ? { value: space } : { missing: copy.noSpace };
    const text = keyword.trim();
    return exceedsCodePoints(text, KEYWORD_MIN_CHARS - 1) ? { value: text } : { missing: copy.keywordTooShort(KEYWORD_MIN_CHARS) };
  }

  async function submit(event: FormEvent): Promise<void> {
    event.preventDefault();
    if (saving || disabled) return;
    const chosen = chosenValue();
    if ('missing' in chosen) return refuse(chosen.missing);
    setSaving(true);
    try {
      await addTriggerFn({
        data: { entityId, type, value: chosen.value, severity: warning ? 'warning' : 'info', message: message.trim() === '' ? null : message.trim() },
      });
      setTag(null);
      setPage(null);
      setKeyword('');
      setMessage('');
      toast(copy.added);
      onAdded();
    } catch (caught) {
      const shown = messageForError(caught);
      if (shown.kind === 'toast') refuse(shown.text);
      else if (shown.kind === 'field') refuse(shown.fields.value ?? messages.errors.invalidField);
      else toast.error(messages.errors.invalidField);
    } finally {
      setSaving(false);
    }
  }

  const clearError = () => setError(undefined);

  return (
    <form noValidate onSubmit={(event) => void submit(event)} className={cn('grid gap-4', disabled && 'opacity-50')}>
      <fieldset disabled={disabled} className="grid min-w-0 gap-4">
        <SegmentedControl
          fit
          aria-label={copy.typesLabel}
          value={type}
          onValueChange={(next) => {
            setType(next);
            clearError();
          }}
          options={TYPES.map((option) => ({ value: option, label: copy.types[option] }))}
        />
        <FormField label={copy.types[type]} error={error} invalidAttempt={attempt}>
          {(control) =>
            type === 'tag' ? (
              <TargetPicker
                key="tag"
                control={control}
                value={tag}
                onChange={(target) => {
                  setTag(target);
                  clearError();
                }}
                search={searchTags}
                placeholder={copy.tagSearch}
                emptyText={copy.noTag}
                disabled={disabled}
              />
            ) : type === 'entity' ? (
              <TargetPicker
                key="page"
                control={control}
                value={page}
                onChange={(target) => {
                  setPage(target);
                  clearError();
                }}
                search={searchPages}
                placeholder={copy.pageSearch}
                emptyText={copy.noPage}
                disabled={disabled}
              />
            ) : type === 'space' ? (
              <NativeSelect {...control} value={space} onChange={(event) => setSpace(event.target.value)} className="[@media(pointer:coarse)]:h-11">
                {openSpaces.map((row) => (
                  <option key={row.id} value={row.id}>
                    {row.name}
                  </option>
                ))}
              </NativeSelect>
            ) : (
              <Input
                {...control}
                value={keyword}
                autoComplete="off"
                onChange={(event) => {
                  setKeyword(firstCodePoints(event.target.value, KEYWORD_MAX_CHARS));
                  clearError();
                }}
                className="[@media(pointer:coarse)]:h-11"
              />
            )
          }
        </FormField>
        <label className="flex cursor-pointer items-center justify-between gap-3 text-small text-fg pointer-coarse:min-h-11">
          {copy.asWarning}
          <Switch checked={warning} onCheckedChange={setWarning} aria-label={copy.asWarning} disabled={disabled} />
        </label>
        <FormField label={copy.message} labelAside={<MessageCounter length={[...message].length} />}>
          {(control) => (
            <Textarea
              {...control}
              rows={3}
              value={message}
              placeholder={copy.messagePlaceholder}
              onChange={(event) => setMessage(firstCodePoints(event.target.value, TRIGGER_MESSAGE_MAX_CHARS))}
            />
          )}
        </FormField>
      </fieldset>
      <div className="flex justify-end">
        <Button type="submit" loading={saving} disabled={disabled}>
          {copy.add}
        </Button>
      </div>
    </form>
  );
}

function MessageCounter({ length }: { length: number }) {
  return (
    <span aria-hidden="true" className="ml-auto font-mono text-micro text-fg-muted">
      {copy.counter(length, TRIGGER_MESSAGE_MAX_CHARS)}
    </span>
  );
}
