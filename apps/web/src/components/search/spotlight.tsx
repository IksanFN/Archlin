import type { SearchHit, SearchResponse, SearchScope } from '@archlin/platform/contracts';
import { SEARCH_QUERY_MAX } from '@archlin/platform/contracts';
import { Button } from '@archlin/ui/components/button';
import { Dialog, DialogContent, DialogTitle } from '@archlin/ui/components/dialog';
import { InlineStatus } from '@archlin/ui/components/inline-status';
import { Kbd } from '@archlin/ui/components/kbd';
import { SegmentedControl } from '@archlin/ui/components/segmented-control';
import { cn } from '@archlin/ui/lib/utils';
import { SectionLabel } from '@archlin/ui/shell/section-label';
import {
  CircleNotchIcon,
  ClockCounterClockwiseIcon,
  CloudSlashIcon,
  MagnifyingGlassIcon,
  PulseIcon,
  TrashIcon,
  XIcon,
} from '@phosphor-icons/react/ssr';
import { useNavigate } from '@tanstack/react-router';
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import type { KeyboardEvent, RefObject } from 'react';
import { messages } from '~/i18n/id';
import { messageForError } from '~/lib/client-errors';
import { searchHref } from '~/lib/search-href';
import type { SearchHref } from '~/lib/search-href';
import {
  createSearchSession,
  SPOTLIGHT_DEBOUNCE_MS,
  SPOTLIGHT_LIMIT,
  SPOTLIGHT_LOADING_DELAY_MS,
} from '~/lib/search-session';
import { COMMANDS, matchCommands } from '~/lib/spotlight-commands';
import type { SpotlightCommand } from '~/lib/spotlight-commands';
import { clearSearchHistoryFn, recordSearchFn, searchFn } from '~/server/functions/search';
import { ResultRow } from './result-row';

const copy = messages.search;
const SECTION_LABEL_CLASS = 'px-3 pt-3 pb-1.5 font-mono text-micro uppercase tracking-[0.04em] text-fg-secondary dark:text-fg-muted';
const MUTED_ON_RAISED = 'text-fg-secondary dark:text-fg-muted';
const COARSE = '[@media(pointer:coarse)]:h-11';

type SpotlightOption =
  | { kind: 'hit'; id: string; hit: SearchHit; href: SearchHref; showSnippet: boolean }
  | { kind: 'history'; id: string; query: string }
  | { kind: 'command'; id: string; command: SpotlightCommand }
  | { kind: 'seeAll'; id: string };

interface SpotlightProps {
  open: boolean;
  scopes: readonly SearchScope[];
  triggerRef: RefObject<HTMLElement | null>;
  seeAllShortcut: string;
  onClose: () => void;
}

interface SpotlightBodyProps {
  scopes: readonly SearchScope[];
  seeAllShortcut: string;
  inputRef: RefObject<HTMLInputElement | null>;
  navigatedRef: RefObject<boolean>;
  onClose: () => void;
}

function SpotlightBody({ scopes, seeAllShortcut, inputRef, navigatedRef, onClose }: SpotlightBodyProps) {
  const navigate = useNavigate();
  const baseId = useId();
  const inputId = `${baseId}-input`;
  const listboxId = `${baseId}-listbox`;
  const recentLabelId = `${baseId}-recent`;
  const historyLabelId = `${baseId}-history`;
  const resultsLabelId = `${baseId}-results`;
  const commandsLabelId = `${baseId}-commands`;
  const seeAllId = `${baseId}-see-all`;

  const listboxRef = useRef<HTMLDivElement>(null);
  const sessionRef = useRef(createSearchSession<SearchResponse>());
  const debounceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const loadingTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const [query, setQuery] = useState('');
  const [scope, setScope] = useState('all');
  const [response, setResponse] = useState<SearchResponse | null>(null);
  const [showLoading, setShowLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);
  const [clearingHistory, setClearingHistory] = useState(false);

  const clearTimers = useCallback(() => {
    if (debounceTimerRef.current !== null) {
      clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = null;
    }
    if (loadingTimerRef.current !== null) {
      clearTimeout(loadingTimerRef.current);
      loadingTimerRef.current = null;
    }
  }, []);

  const redirectToLogin = useCallback(() => {
    navigatedRef.current = true;
    onClose();
    void navigate({ to: '/login' });
  }, [navigate, navigatedRef, onClose]);

  const executeSearch = useCallback(
    (q: string, nextScope: string) => {
      clearTimers();
      const seq = sessionRef.current.next();
      loadingTimerRef.current = setTimeout(() => {
        if (sessionRef.current.latest() === seq) setShowLoading(true);
      }, SPOTLIGHT_LOADING_DELAY_MS);

      void searchFn({
        data: {
          q,
          scope: nextScope === 'all' ? 'all' : [nextScope],
          filters: {},
          limit: SPOTLIGHT_LIMIT,
          offset: 0,
        },
      }).then(
        (data) => {
          if (loadingTimerRef.current !== null) {
            clearTimeout(loadingTimerRef.current);
            loadingTimerRef.current = null;
          }
          if (!sessionRef.current.accept(seq, data)) return;
          setResponse(data);
          setFailed(false);
          setShowLoading(false);
          setActiveIndex(0);
        },
        (error: unknown) => {
          if (loadingTimerRef.current !== null) {
            clearTimeout(loadingTimerRef.current);
            loadingTimerRef.current = null;
          }
          if (sessionRef.current.latest() !== seq) return;
          if (messageForError(error).kind === 'redirect_login') {
            redirectToLogin();
            return;
          }
          setShowLoading(false);
          setFailed(true);
        },
      );
    },
    [clearTimers, redirectToLogin],
  );

  useEffect(() => {
    navigatedRef.current = false;
    const session = sessionRef.current;
    executeSearch('', 'all');
    return () => {
      clearTimers();
      session.next();
    };
  }, [clearTimers, executeSearch, navigatedRef]);

  const scopeOptions = useMemo(
    () => [{ value: 'all', label: copy.scopeAll }, ...scopes.map((entry) => ({ value: entry.kind, label: entry.label }))],
    [scopes],
  );

  const { recentOptions, historyOptions, resultOptions, commandOptions, seeAllOptions, allOptions } = useMemo(() => {
    const recent: Extract<SpotlightOption, { kind: 'hit' }>[] = [];
    const history: Extract<SpotlightOption, { kind: 'history' }>[] = [];
    const results: Extract<SpotlightOption, { kind: 'hit' }>[] = [];
    const commands: Extract<SpotlightOption, { kind: 'command' }>[] = [];
    const seeAll: Extract<SpotlightOption, { kind: 'seeAll' }>[] = [];

    if (!failed && response !== null) {
      if (response.mode === 'empty') {
        for (const hit of response.recent) {
          const href = searchHref(hit);
          if (href === null) continue;
          recent.push({ kind: 'hit', id: `${baseId}-recent-${hit.entityId}`, hit, href, showSnippet: false });
        }
        response.history.forEach((entry, index) => {
          history.push({ kind: 'history', id: `${baseId}-history-${index}`, query: entry });
        });
      } else {
        for (const hit of response.items.slice(0, SPOTLIGHT_LIMIT)) {
          const href = searchHref(hit);
          if (href === null) continue;
          results.push({ kind: 'hit', id: `${baseId}-hit-${hit.entityId}`, hit, href, showSnippet: true });
        }
        for (const command of matchCommands(query, COMMANDS)) {
          commands.push({ kind: 'command', id: `${baseId}-cmd-${command.id}`, command });
        }
        // Only worth offering when this list is already a partial view of something the page can show in full.
        if (results.length > 0 && query.trim() !== '') seeAll.push({ kind: 'seeAll', id: seeAllId });
      }
    }

    const combined: SpotlightOption[] = [...recent, ...history, ...results, ...commands, ...seeAll];
    return {
      recentOptions: recent,
      historyOptions: history,
      resultOptions: results,
      commandOptions: commands,
      seeAllOptions: seeAll,
      allOptions: combined,
    };
  }, [baseId, failed, query, response, seeAllId]);

  const boundedActiveIndex = allOptions.length === 0 ? -1 : Math.min(activeIndex, allOptions.length - 1);
  const activeOption = boundedActiveIndex >= 0 ? allOptions[boundedActiveIndex] : undefined;

  useEffect(() => {
    if (activeOption === undefined) return;
    const element = listboxRef.current?.querySelector<HTMLElement>(`#${CSS.escape(activeOption.id)}`);
    element?.scrollIntoView({ block: 'nearest' });
  }, [activeOption]);

  const handleQueryChange = (nextQuery: string): void => {
    setQuery(nextQuery);
    clearTimers();
    debounceTimerRef.current = setTimeout(() => {
      executeSearch(nextQuery, scope);
    }, SPOTLIGHT_DEBOUNCE_MS);
  };

  const handleScopeChange = (nextScope: string): void => {
    setScope(nextScope);
    executeSearch(query, nextScope);
    inputRef.current?.focus();
  };

  const openFullResults = useCallback(async (): Promise<void> => {
    navigatedRef.current = true;
    onClose();
    await navigate({ to: '/search', search: { q: query.trim(), scope } });
  }, [navigate, navigatedRef, onClose, query, scope]);

  const activateOption = useCallback(
    async (option: SpotlightOption): Promise<void> => {
      if (option.kind === 'seeAll') {
        await openFullResults();
        return;
      }
      if (option.kind === 'history') {
        setQuery(option.query);
        executeSearch(option.query, scope);
        inputRef.current?.focus();
        return;
      }
      if (option.kind === 'command') {
        navigatedRef.current = true;
        onClose();
        await navigate({ to: option.command.to });
        return;
      }
      const trimmed = query.trim();
      if (trimmed !== '') {
        try {
          await recordSearchFn({ data: { q: trimmed } });
        } catch (error) {
          if (import.meta.env.DEV) console.error('recordSearchFn failed', error);
        }
      }
      navigatedRef.current = true;
      onClose();
      await navigate(option.href);
    },
    [executeSearch, inputRef, navigate, navigatedRef, onClose, openFullResults, query, scope],
  );

  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>): void => {
    if (event.key === 'ArrowDown') {
      if (allOptions.length === 0) return;
      event.preventDefault();
      setActiveIndex((current) => (current + 1) % allOptions.length);
      return;
    }
    if (event.key === 'ArrowUp') {
      if (allOptions.length === 0) return;
      event.preventDefault();
      setActiveIndex((current) => (current - 1 + allOptions.length) % allOptions.length);
      return;
    }
    if (event.key === 'Enter' && !event.nativeEvent.isComposing && (event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      void openFullResults();
      return;
    }
    if (event.key === 'Enter' && !event.nativeEvent.isComposing && activeOption !== undefined) {
      event.preventDefault();
      void activateOption(activeOption);
    }
  };

  const handleClearHistory = async (): Promise<void> => {
    if (clearingHistory) return;
    setClearingHistory(true);
    try {
      await clearSearchHistoryFn({ data: {} });
      executeSearch('', scope);
      inputRef.current?.focus();
    } catch (error) {
      if (messageForError(error).kind === 'redirect_login') {
        redirectToLogin();
        return;
      }
      setFailed(true);
    } finally {
      setClearingHistory(false);
    }
  };

  const isDegraded = response !== null && response.mode !== 'empty' && response.degraded.includes('semantic');
  const trimmedQuery = query.trim();
  const isNoResults =
    !failed &&
    response !== null &&
    response.mode !== 'empty' &&
    resultOptions.length === 0 &&
    commandOptions.length === 0 &&
    trimmedQuery !== '';

  let optionCursor = 0;

  return (
    <>
      {/* The row is the field frame and carries the focus mark; an outline on the full-height input clips at the dialog edge. */}
      <div className="flex h-14 shrink-0 items-center gap-3 border-b border-line-subtle px-4 transition-[border-color] duration-[120ms] ease-out focus-within:border-b-focus">
        <MagnifyingGlassIcon aria-hidden="true" size={20} className="shrink-0 text-fg-muted" />
        <label htmlFor={inputId} className="sr-only">
          {copy.inputLabel}
        </label>
        <input
          ref={inputRef}
          id={inputId}
          type="text"
          role="combobox"
          aria-expanded={allOptions.length > 0}
          aria-controls={listboxId}
          aria-activedescendant={activeOption?.id}
          aria-autocomplete="list"
          value={query}
          maxLength={SEARCH_QUERY_MAX}
          autoComplete="off"
          spellCheck={false}
          placeholder={copy.placeholder}
          className="h-full min-w-0 flex-1 bg-transparent text-ui text-fg outline-none placeholder:text-fg-secondary dark:placeholder:text-fg-muted"
          onChange={(event) => handleQueryChange(event.target.value)}
          onKeyDown={handleKeyDown}
        />
        <Kbd className="hidden text-fg-secondary sm:inline-flex">Esc</Kbd>
        <Button
          variant="ghost"
          aria-label={messages.editor.find.close}
          className="size-11 shrink-0 px-0 text-fg-secondary sm:hidden"
          onClick={onClose}
        >
          <XIcon aria-hidden="true" size={20} />
        </Button>
      </div>

      {isDegraded ? (
        <div className={cn('flex shrink-0 items-center gap-2 border-b border-line-subtle px-4 py-2 text-micro', MUTED_ON_RAISED)}>
          <CloudSlashIcon aria-hidden="true" size={16} className="shrink-0" />
          <span>{copy.degraded}</span>
        </div>
      ) : null}

      <div className="shrink-0 px-4 pt-3 pb-1">
        <SegmentedControl
          value={scope}
          onValueChange={handleScopeChange}
          options={scopeOptions}
          aria-label={copy.scopeLabel}
          className="w-fit max-w-full"
        />
      </div>

      <div
        aria-live="polite"
        className={showLoading ? cn('flex shrink-0 items-center gap-2 px-4 pt-2 text-small', MUTED_ON_RAISED) : 'sr-only'}
      >
        {showLoading ? (
          <>
            <CircleNotchIcon aria-hidden="true" size={14} className="shrink-0 animate-spin" />
            <span>{copy.searching}</span>
          </>
        ) : null}
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-2">
        {failed ? (
          <div className="flex flex-wrap items-center justify-between gap-3 px-2 py-4">
            <InlineStatus variant="danger" className="min-w-0 flex-1">
              {copy.failed}
            </InlineStatus>
            <Button variant="outline" size="row" className={COARSE} onClick={() => executeSearch(query, scope)}>
              {copy.retry}
            </Button>
          </div>
        ) : null}

        {isNoResults ? (
          <div className="px-3 py-6">
            <p className="text-small font-medium text-fg">{copy.noResults(trimmedQuery)}</p>
            {scope !== 'all' ? <p className={cn('mt-1 text-small', MUTED_ON_RAISED)}>{copy.noResultsHint}</p> : null}
          </div>
        ) : null}

        <div
          ref={listboxRef}
          id={listboxId}
          role="listbox"
          aria-label={copy.results}
          className={allOptions.length === 0 ? 'hidden' : 'flex flex-col'}
        >
          {recentOptions.length > 0 ? (
            <div role="group" aria-labelledby={recentLabelId}>
              <div id={recentLabelId} role="presentation">
                <SectionLabel className={SECTION_LABEL_CLASS}>{copy.recent}</SectionLabel>
              </div>
              {recentOptions.map((option) => {
                const index = optionCursor++;
                return (
                  <ResultRow
                    key={option.id}
                    id={option.id}
                    hit={option.hit}
                    selected={index === boundedActiveIndex}
                    showSnippet={false}
                    onHover={() => setActiveIndex(index)}
                    onSelect={() => void activateOption(option)}
                  />
                );
              })}
            </div>
          ) : null}

          {historyOptions.length > 0 ? (
            <div role="group" aria-labelledby={historyLabelId}>
              <div id={historyLabelId} role="presentation">
                <SectionLabel className={SECTION_LABEL_CLASS}>{copy.history}</SectionLabel>
              </div>
              {historyOptions.map((option) => {
                const index = optionCursor++;
                const selected = index === boundedActiveIndex;
                return (
                  <div
                    key={option.id}
                    id={option.id}
                    role="option"
                    aria-selected={selected}
                    className={cn(
                      'group/row flex min-h-10 cursor-pointer items-center gap-3 rounded-md px-3 py-2 text-left text-small',
                      selected ? 'bg-selected text-fg' : 'text-fg-secondary fine-hover:bg-overlay',
                    )}
                    onMouseDown={(event) => event.preventDefault()}
                    onMouseEnter={() => setActiveIndex(index)}
                    onClick={() => void activateOption(option)}
                  >
                    <ClockCounterClockwiseIcon
                      aria-hidden="true"
                      size={16}
                      className={cn('shrink-0', selected ? 'text-fg' : 'text-fg-muted group-hover/row:text-fg')}
                    />
                    <span className="min-w-0 flex-1 truncate">{option.query}</span>
                  </div>
                );
              })}
            </div>
          ) : null}

          {resultOptions.length > 0 ? (
            <div role="group" aria-labelledby={resultsLabelId}>
              <div id={resultsLabelId} role="presentation">
                <SectionLabel className={SECTION_LABEL_CLASS}>{copy.results}</SectionLabel>
              </div>
              {resultOptions.map((option) => {
                const index = optionCursor++;
                return (
                  <ResultRow
                    key={option.id}
                    id={option.id}
                    hit={option.hit}
                    selected={index === boundedActiveIndex}
                    showSnippet
                    onHover={() => setActiveIndex(index)}
                    onSelect={() => void activateOption(option)}
                  />
                );
              })}
            </div>
          ) : null}

          {commandOptions.length > 0 ? (
            <div role="group" aria-labelledby={commandsLabelId}>
              <div id={commandsLabelId} role="presentation">
                <SectionLabel className={SECTION_LABEL_CLASS}>{copy.commands}</SectionLabel>
              </div>
              {commandOptions.map((option) => {
                const index = optionCursor++;
                const selected = index === boundedActiveIndex;
                const CommandIcon = option.command.id === 'open-system-status' ? PulseIcon : TrashIcon;
                return (
                  <div
                    key={option.id}
                    id={option.id}
                    role="option"
                    aria-selected={selected}
                    className={cn(
                      'group/row flex min-h-10 cursor-pointer items-center gap-3 rounded-md px-3 py-2 text-left text-small',
                      selected ? 'bg-selected text-fg' : 'text-fg-secondary fine-hover:bg-overlay',
                    )}
                    onMouseDown={(event) => event.preventDefault()}
                    onMouseEnter={() => setActiveIndex(index)}
                    onClick={() => void activateOption(option)}
                  >
                    <CommandIcon
                      aria-hidden="true"
                      size={16}
                      className={cn('shrink-0', selected ? 'text-fg' : 'text-fg-muted group-hover/row:text-fg')}
                    />
                    <span className="min-w-0 flex-1 truncate">{option.command.label}</span>
                  </div>
                );
              })}
            </div>
          ) : null}
          {seeAllOptions.map((option) => {
            const index = optionCursor++;
            const selected = index === boundedActiveIndex;
            return (
              <div
                key={option.id}
                id={option.id}
                role="option"
                aria-selected={selected}
                className={cn(
                  'group/row flex min-h-10 cursor-pointer items-center gap-3 rounded-md px-3 py-2 text-left text-small',
                  selected ? 'bg-selected text-fg' : 'text-fg-secondary fine-hover:bg-overlay',
                )}
                onMouseDown={(event) => event.preventDefault()}
                onMouseEnter={() => setActiveIndex(index)}
                onClick={() => void activateOption(option)}
              >
                <MagnifyingGlassIcon
                  aria-hidden="true"
                  size={16}
                  className={cn('shrink-0', selected ? 'text-fg' : 'text-fg-muted group-hover/row:text-fg')}
                />
                <span className="min-w-0 flex-1 truncate">{copy.seeAll(trimmedQuery)}</span>
                <Kbd className="hidden shrink-0 text-fg-secondary sm:inline-flex">{seeAllShortcut}</Kbd>
              </div>
            );
          })}
        </div>

        {!failed && response?.mode === 'empty' && historyOptions.length > 0 ? (
          <div className="mt-1 flex justify-end px-2">
            <Button variant="ghost" size="row" className={COARSE} loading={clearingHistory} onClick={() => void handleClearHistory()}>
              {copy.clearHistory}
            </Button>
          </div>
        ) : null}
      </div>

      <div className="hidden shrink-0 items-center gap-4 border-t border-line-subtle bg-overlay px-4 py-2.5 text-micro text-fg-secondary sm:flex">
        <span className="inline-flex items-center gap-1.5">
          <Kbd className="text-fg-secondary">↑↓</Kbd>
          <span>{copy.hints.move}</span>
        </span>
        <span className="inline-flex items-center gap-1.5">
          <Kbd className="text-fg-secondary">↵</Kbd>
          <span>{copy.hints.open}</span>
        </span>
        <span className="inline-flex items-center gap-1.5">
          <Kbd className="text-fg-secondary">Esc</Kbd>
          <span>{copy.hints.close}</span>
        </span>
      </div>
    </>
  );
}

export function Spotlight({ open, scopes, triggerRef, seeAllShortcut, onClose }: SpotlightProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  // Closing because we navigated away should let the destination route keep focus instead of pulling it back to the trigger.
  const navigatedRef = useRef(false);

  return (
    <Dialog open={open} onOpenChange={(next) => (next ? undefined : onClose())}>
      <DialogContent
        aria-describedby={undefined}
        overlayClassName="transition-none data-[state=open]:animate-none data-[state=closed]:animate-none"
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          inputRef.current?.focus();
        }}
        onCloseAutoFocus={(event) => {
          // Radix restores focus only to a DialogTrigger; Spotlight opens from NavAction or Ctrl/Cmd+K, so we restore explicitly.
          event.preventDefault();
          if (!navigatedRef.current) triggerRef.current?.focus();
          triggerRef.current = null;
        }}
        className={cn(
          'flex flex-col gap-0 overflow-hidden p-0 transition-none',
          'data-[state=open]:animate-none data-[state=closed]:animate-none',
          'inset-0 top-0 left-0 h-dvh max-h-dvh w-full max-w-none translate-x-0 translate-y-0 rounded-none border-0',
          'sm:inset-auto sm:top-[12vh] sm:left-1/2 sm:h-auto sm:max-h-[min(76dvh,640px)] sm:w-[620px] sm:max-w-[calc(100vw-32px)] sm:-translate-x-1/2 sm:translate-y-0 sm:rounded-xl sm:border sm:border-line-subtle',
        )}
      >
        <DialogTitle className="sr-only">{copy.inputLabel}</DialogTitle>
        {open ? (
          <SpotlightBody
            scopes={scopes}
            seeAllShortcut={seeAllShortcut}
            inputRef={inputRef}
            navigatedRef={navigatedRef}
            onClose={onClose}
          />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}
