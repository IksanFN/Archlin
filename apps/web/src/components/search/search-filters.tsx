import type { NoteTypeSummary } from '@archlin/modules-knowledge/shared';
import type { SpaceSummary, TagRef } from '@archlin/platform/contracts';
import { Badge } from '@archlin/ui/components/badge';
import { Button } from '@archlin/ui/components/button';
import { ChipInput } from '@archlin/ui/components/chip-input';
import { Collapsible, CollapsibleChevron, CollapsibleContent, CollapsibleTrigger } from '@archlin/ui/components/collapsible';
import { FormField } from '@archlin/ui/components/form-field';
import { Input } from '@archlin/ui/components/input';
import { NativeSelect } from '@archlin/ui/components/native-select';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { messages } from '~/i18n/id';
import { activeFilterCount, patchParams } from '~/lib/search-params';
import type { SearchPageParams } from '~/lib/search-params';
import { suggestTagsFn, tagsByIdFn } from '~/server/functions/tags';

const copy = messages.search.filters;
const MAX_TAGS = 20;
const SUGGEST_DEBOUNCE_MS = 150;
// Controls grow to the 44px touch size on touch screens, as Button icon-sm does.
const COARSE = '[@media(pointer:coarse)]:h-11';

interface SearchFiltersProps {
  params: SearchPageParams;
  spaces: readonly SpaceSummary[];
  noteTypes: readonly NoteTypeSummary[];
  onUpdate(update: (prev: SearchPageParams) => SearchPageParams): void;
  onClear(): void;
}

function withKnown(known: readonly TagRef[], found: readonly TagRef[]): TagRef[] {
  const merged = new Map(known.map((tag) => [tag.id, tag]));
  for (const tag of found) merged.set(tag.id, tag);
  return [...merged.values()];
}

// The URL holds tag ids and the field shows names; a name not seen in the suggestions is fetched by id.
function useTagField(params: SearchPageParams, onUpdate: SearchFiltersProps['onUpdate']) {
  const [known, setKnown] = useState<TagRef[]>([]);
  const [suggestions, setSuggestions] = useState<TagRef[]>([]);
  const [rejected, setRejected] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const sequence = useRef(0);

  const selectedIds = useMemo(() => params.tags ?? [], [params.tags]);
  // A string key, so an id that never resolves (a deleted tag) is fetched once, not again on every suggestion.
  const unresolvedKey = selectedIds.filter((id) => !known.some((tag) => tag.id === id)).join(',');

  useEffect(() => {
    if (unresolvedKey === '') return;
    let cancelled = false;
    tagsByIdFn({ data: { ids: unresolvedKey.split(',') } }).then(
      (found) => {
        if (!cancelled) setKnown((current) => withKnown(current, found));
      },
      () => {
        // Names are a display aid; a tag that stays unresolved still filters and can be removed under a generic label.
      },
    );
    return () => {
      cancelled = true;
    };
  }, [unresolvedKey]);

  useEffect(
    () => () => {
      if (timer.current !== null) clearTimeout(timer.current);
    },
    [],
  );

  const chips = selectedIds.map((id, index) => ({
    id,
    label: known.find((tag) => tag.id === id)?.name ?? `${copy.unknownTag} ${index + 1}`,
  }));

  const queryChanged = useCallback((query: string) => {
    setRejected(null);
    if (timer.current !== null) clearTimeout(timer.current);
    const prefix = query.trim();
    sequence.current += 1;
    const seq = sequence.current;
    if (prefix === '') {
      setSuggestions([]);
      return;
    }
    timer.current = setTimeout(() => {
      suggestTagsFn({ data: { prefix } }).then(
        (found) => {
          if (seq !== sequence.current) return;
          setSuggestions(found);
          setKnown((current) => withKnown(current, found));
        },
        () => {
          // Suggestions only speed up typing; without them nothing can be added, and the field says so when a typed name is refused.
          if (seq === sequence.current) setSuggestions([]);
        },
      );
    }, SUGGEST_DEBOUNCE_MS);
  }, []);

  const changed = (names: string[]) => {
    const byName = new Map<string, string>();
    for (const tag of known) byName.set(tag.name.toLowerCase(), tag.id);
    for (const chip of chips) byName.set(chip.label.toLowerCase(), chip.id);
    const ids: string[] = [];
    let refused: string | null = null;
    for (const name of names) {
      const id = byName.get(name.toLowerCase());
      if (id === undefined) refused = name;
      else if (!ids.includes(id)) ids.push(id);
    }
    setRejected(refused);
    if (ids.length === selectedIds.length && ids.every((id, index) => id === selectedIds[index])) return;
    onUpdate((prev) => patchParams(prev, { tags: ids }));
  };

  return { chips, suggestions: suggestions.map((tag) => tag.name), rejected, queryChanged, changed };
}

export function SearchFilters({ params, spaces, noteTypes, onUpdate, onClear }: SearchFiltersProps) {
  const [open, setOpen] = useState(false);
  const count = activeFilterCount(params);
  const tagField = useTagField(params, onUpdate);

  const spaceKnown = params.space === undefined || spaces.some((space) => space.id === params.space);
  const typeKnown = params.type === undefined || noteTypes.some((type) => type.id === params.type);

  return (
    <Collapsible open={open} onOpenChange={setOpen}>
      <CollapsibleTrigger className="flex h-11 items-center gap-2 rounded-md text-small font-medium text-fg sm:hidden">
        <CollapsibleChevron />
        {copy.label}
        {count > 0 ? <Badge>{count}</Badge> : null}
      </CollapsibleTrigger>
      {/* Mounted at every width: from sm up the trigger is gone and the fields always show; below it, closed means hidden. */}
      <CollapsibleContent forceMount className="-m-1 p-1 max-sm:data-[state=closed]:hidden">
        <div className="grid gap-4 pt-2 sm:grid-cols-2 sm:pt-0">
          <FormField label={copy.space}>
            {(control) => (
              <NativeSelect
                {...control}
                className={COARSE}
                value={params.space ?? ''}
                onChange={(event) => {
                  const value = event.target.value;
                  onUpdate((prev) => patchParams(prev, { space: value === '' ? undefined : value }));
                }}
              >
                <option value="">{copy.allSpaces}</option>
                {spaceKnown ? null : <option value={params.space}>{copy.unknownOption}</option>}
                {spaces.map((space) => (
                  <option key={space.id} value={space.id}>
                    {space.archivedAt === null ? space.name : `${space.name}${copy.archivedSuffix}`}
                  </option>
                ))}
              </NativeSelect>
            )}
          </FormField>
          <FormField label={copy.type}>
            {(control) => (
              <NativeSelect
                {...control}
                className={COARSE}
                value={params.type ?? ''}
                onChange={(event) => {
                  const value = event.target.value;
                  onUpdate((prev) => patchParams(prev, { type: value === '' ? undefined : value }));
                }}
              >
                <option value="">{copy.allTypes}</option>
                {typeKnown ? null : <option value={params.type}>{copy.unknownOption}</option>}
                {noteTypes.map((type) => (
                  <option key={type.id} value={type.id}>
                    {type.name}
                  </option>
                ))}
              </NativeSelect>
            )}
          </FormField>
          <FormField
            label={copy.tags}
            className="sm:col-span-2"
            helper={tagField.rejected === null ? undefined : copy.tagNotFound(tagField.rejected)}
          >
            {(control) => (
              <ChipInput
                {...control}
                values={tagField.chips.map((chip) => chip.label)}
                onChange={tagField.changed}
                max={MAX_TAGS}
                maxChipLength={48}
                chipPrefix="#"
                suggestions={tagField.suggestions}
                onQueryChange={tagField.queryChanged}
                labels={{ input: copy.tagsPlaceholder, remove: copy.removeTag, limit: copy.tagsLimit }}
              />
            )}
          </FormField>
          <fieldset className="grid gap-4 sm:col-span-2 sm:grid-cols-2">
            <legend className="sr-only">{copy.modified}</legend>
            <FormField label={copy.from}>
              {(control) => (
                <Input
                  {...control}
                  className={COARSE}
                  type="date"
                  value={params.from ?? ''}
                  {...(params.to === undefined ? {} : { max: params.to })}
                  onChange={(event) => {
                    const value = event.target.value;
                    onUpdate((prev) => patchParams(prev, { from: value }));
                  }}
                />
              )}
            </FormField>
            <FormField label={copy.to}>
              {(control) => (
                <Input
                  {...control}
                  className={COARSE}
                  type="date"
                  value={params.to ?? ''}
                  {...(params.from === undefined ? {} : { min: params.from })}
                  onChange={(event) => {
                    const value = event.target.value;
                    onUpdate((prev) => patchParams(prev, { to: value }));
                  }}
                />
              )}
            </FormField>
          </fieldset>
          {count > 0 ? (
            <div className="sm:col-span-2">
              <Button variant="ghost" className={COARSE} onClick={onClear}>
                {copy.clear}
              </Button>
            </div>
          ) : null}
        </div>
      </CollapsibleContent>
    </Collapsible>
  );
}
