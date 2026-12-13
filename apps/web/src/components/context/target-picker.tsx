import { Input } from '@archlin/ui/components/input';
import { cn } from '@archlin/ui/lib/utils';
import { MagnifyingGlassIcon } from '@phosphor-icons/react/ssr';
import { useEffect, useId, useRef, useState } from 'react';
import type { KeyboardEvent } from 'react';
import type { FieldControlProps } from '@archlin/ui/components/form-field';
import { messages } from '~/i18n/id';

export interface Target {
  id: string;
  name: string;
  // Tells two pages with the same title apart.
  detail?: string;
}

const DEBOUNCE_MS = 150;

type Found = { status: 'searching' } | { status: 'error' } | { status: 'ready'; targets: Target[] };

// A combobox over tags or pages: only an existing one can be picked.
export function TargetPicker({
  control,
  value,
  onChange,
  search,
  placeholder,
  emptyText,
  disabled,
}: {
  control: FieldControlProps;
  value: Target | null;
  onChange(target: Target | null): void;
  search(query: string): Promise<Target[]>;
  placeholder: string;
  emptyText: string;
  disabled: boolean;
}) {
  const listId = useId();
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const [found, setFound] = useState<Found>({ status: 'searching' });
  const sequence = useRef(0);

  useEffect(() => {
    if (!open) return undefined;
    const seq = ++sequence.current;
    const timer = window.setTimeout(() => {
      search(query.trim()).then(
        (targets) => {
          if (seq !== sequence.current) return;
          setFound({ status: 'ready', targets });
          setActive(-1);
        },
        () => {
          if (seq === sequence.current) setFound({ status: 'error' });
        },
      );
    }, DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [open, query, search]);

  const targets = open && found.status === 'ready' ? found.targets : [];

  function pick(target: Target): void {
    onChange(target);
    setQuery('');
    setOpen(false);
  }

  function handleKeyDown(event: KeyboardEvent<HTMLInputElement>): void {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      setOpen(true);
      if (targets.length === 0) return;
      const step = event.key === 'ArrowDown' ? 1 : -1;
      setActive((index) => (index < 0 ? (step > 0 ? 0 : targets.length - 1) : (index + step + targets.length) % targets.length));
    } else if (event.key === 'Enter' && open) {
      // Picking from the list must not submit the dialog's form.
      event.preventDefault();
      const target = targets[active];
      if (target !== undefined) pick(target);
    } else if (event.key === 'Escape' && open) {
      // The dialog would close on this key too, which is not what an open list means by it.
      event.preventDefault();
      event.stopPropagation();
      setOpen(false);
    }
  }

  return (
    <div className="flex min-w-0 flex-col gap-1">
      <Input
        {...control}
        role="combobox"
        autoComplete="off"
        disabled={disabled}
        leadingIcon={<MagnifyingGlassIcon aria-hidden="true" />}
        aria-expanded={open}
        aria-controls={listId}
        aria-autocomplete="list"
        aria-activedescendant={open && active >= 0 && active < targets.length ? `${listId}-${active}` : undefined}
        placeholder={placeholder}
        value={open || value === null ? query : value.name}
        onFocus={() => setOpen(true)}
        onClick={() => setOpen(true)}
        onBlur={() => setOpen(false)}
        onChange={(event) => {
          setQuery(event.target.value);
          setOpen(true);
          onChange(null);
        }}
        onKeyDown={handleKeyDown}
        className="[@media(pointer:coarse)]:h-11"
      />
      <ul
        id={listId}
        role="listbox"
        hidden={targets.length === 0}
        className="max-h-44 overflow-auto rounded-md border border-line-subtle bg-surface-raised p-1"
      >
        {targets.map((target, index) => (
          <li
            key={target.id}
            id={`${listId}-${index}`}
            role="option"
            aria-selected={index === active}
            // Mouse down would blur the input and close the list before the click lands.
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => pick(target)}
            className={cn(
              'cursor-pointer rounded-sm px-2.5 py-1.5 text-small wrap-anywhere text-fg-secondary [@media(pointer:coarse)]:min-h-11 [@media(pointer:coarse)]:content-center',
              index === active ? 'bg-surface-hover text-fg' : 'hover:bg-overlay',
            )}
          >
            {target.name === '' ? messages.page.untitled : target.name}
            {target.detail === undefined ? null : <span className="block font-mono text-micro text-fg-muted">{target.detail}</span>}
          </li>
        ))}
      </ul>
      {open && targets.length === 0 ? (
        <p role="status" className="text-micro text-fg-muted">
          {found.status === 'searching'
            ? messages.triggers.searching
            : found.status === 'error'
              ? messages.triggers.searchFailed
              : emptyText}
        </p>
      ) : null}
    </div>
  );
}
