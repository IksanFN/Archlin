import { SOURCE_LABEL_MAX_CHARS } from '@archlin/platform/contracts';
import { Input } from '@archlin/ui/components/input';
import { Label } from '@archlin/ui/components/label';
import { cn } from '@archlin/ui/lib/utils';
import { TagIcon, WarningIcon } from '@phosphor-icons/react/ssr';
import { useState } from 'react';
import type { KeyboardEvent } from 'react';
import { messages } from '~/i18n/id';
import { matchingSources } from '~/lib/source-suggestions';

export interface SourceFieldProps {
  id: string;
  value: string;
  onChange(value: string): void;
  suggestions: readonly string[];
  label: string;
  error?: string | undefined;
  helper?: string | undefined;
  disabled?: boolean;
}

// The list sits in the flow rather than floating: inside a dialog a floating layer is clipped and cannot scroll.
export function SourceField({ id, value, onChange, suggestions, label, error, helper, disabled = false }: SourceFieldProps) {
  const listId = `${id}-suggestions`;
  const messageId = `${id}-message`;
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const options = matchingSources(suggestions, value);
  const expanded = open && !disabled && options.length > 0;
  const activeId = expanded && active >= 0 && active < options.length ? `${listId}-${active}` : undefined;
  const message = error ?? helper;

  function close(): void {
    setOpen(false);
    setActive(-1);
  }

  function pick(option: string): void {
    onChange(option);
    close();
  }

  function handleKeyDown(event: KeyboardEvent<HTMLInputElement>): void {
    if (event.nativeEvent.isComposing) return;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      if (options.length === 0) return;
      event.preventDefault();
      const step = event.key === 'ArrowDown' ? 1 : -1;
      setOpen(true);
      setActive((current) => {
        if (!expanded || current < 0) return step > 0 ? 0 : options.length - 1;
        return (current + step + options.length) % options.length;
      });
    } else if (event.key === 'Enter' && expanded && !event.ctrlKey && !event.metaKey) {
      const picked = options[active];
      if (picked === undefined) return;
      event.preventDefault();
      pick(picked);
    } else if (event.key === 'Escape' && expanded) {
      event.preventDefault();
      event.stopPropagation();
      close();
    }
  }

  return (
    <div className="flex min-w-0 flex-col gap-2">
      <Label htmlFor={id}>{label}</Label>
      <Input
        id={id}
        className="[@media(pointer:coarse)]:h-11"
        leadingIcon={<TagIcon aria-hidden="true" />}
        role="combobox"
        aria-autocomplete="list"
        aria-expanded={expanded}
        aria-controls={listId}
        aria-activedescendant={activeId}
        aria-describedby={message === undefined ? undefined : messageId}
        aria-invalid={error === undefined ? undefined : true}
        autoComplete="off"
        maxLength={SOURCE_LABEL_MAX_CHARS}
        disabled={disabled}
        value={value}
        onChange={(event) => {
          onChange(event.target.value);
          setOpen(true);
          setActive(-1);
        }}
        onClick={() => setOpen(true)}
        onKeyDown={handleKeyDown}
        onBlur={close}
      />
      <ul
        id={listId}
        role="listbox"
        aria-label={messages.capture.source.suggestions}
        hidden={!expanded}
        className="max-h-60 overflow-y-auto rounded-md border border-line-subtle bg-surface-raised p-1"
      >
        {expanded
          ? options.map((option, index) => (
              <li
                key={option}
                id={`${listId}-${index}`}
                role="option"
                aria-selected={index === active}
                // Mouse down would blur the input and close the list before the click lands.
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => pick(option)}
                className={cn(
                  // Stacked options grow instead of padding their hit area, which would cover the next option.
                  'cursor-pointer rounded-sm px-2.5 py-1.5 text-small wrap-anywhere text-fg-secondary [@media(pointer:coarse)]:flex [@media(pointer:coarse)]:min-h-11 [@media(pointer:coarse)]:items-center',
                  index === active ? 'bg-surface-hover text-fg' : 'hover:bg-overlay',
                )}
              >
                {option}
              </li>
            ))
          : null}
      </ul>
      {error !== undefined ? (
        <p id={messageId} role="alert" className="flex items-center gap-1.5 text-micro text-danger">
          <WarningIcon aria-hidden="true" size={14} className="shrink-0" />
          {error}
        </p>
      ) : helper !== undefined ? (
        <p id={messageId} className="text-micro text-fg-muted">
          {helper}
        </p>
      ) : null}
    </div>
  );
}
