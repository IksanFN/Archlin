import type { SearchScope } from '@archlin/platform/contracts';
import { createContext, use, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { messages } from '~/i18n/id';
import { currentPlatformIsMac, useIsMac } from '~/lib/platform';
import { searchScopesFn } from '~/server/functions/search';
import { Spotlight } from './spotlight';

interface SpotlightContextValue {
  open(): void;
  close(): void;
  isOpen: boolean;
  shortcutLabel: string;
}

const SpotlightContext = createContext<SpotlightContextValue | null>(null);

export function SpotlightProvider({ children }: { children: ReactNode }) {
  const [isOpen, setIsOpen] = useState(false);
  const isMac = useIsMac();
  const [scopes, setScopes] = useState<SearchScope[]>([]);
  const scopesLoadedRef = useRef(false);
  const triggerRef = useRef<HTMLElement | null>(null);

  const ensureScopes = useCallback(() => {
    if (scopesLoadedRef.current) return;
    scopesLoadedRef.current = true;
    void searchScopesFn({ data: {} }).then(
      (loaded) => setScopes(loaded),
      () => {
        scopesLoadedRef.current = false;
      },
    );
  }, []);

  const rememberTrigger = useCallback(() => {
    triggerRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  }, []);

  const open = useCallback(() => {
    rememberTrigger();
    ensureScopes();
    setIsOpen(true);
  }, [ensureScopes, rememberTrigger]);

  const close = useCallback(() => {
    setIsOpen(false);
  }, []);

  useEffect(() => {
    const mac = currentPlatformIsMac();
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.isComposing || event.altKey || event.shiftKey) return;
      if (event.key.toLowerCase() !== 'k') return;
      const matched = mac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;
      if (!matched) return;
      event.preventDefault();
      setIsOpen((current) => {
        if (!current) {
          rememberTrigger();
          ensureScopes();
        }
        return !current;
      });
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [ensureScopes, rememberTrigger]);

  const shortcutLabel = isMac ? messages.search.shortcutMac : messages.search.shortcutWindows;
  const value = useMemo<SpotlightContextValue>(
    () => ({ open, close, isOpen, shortcutLabel }),
    [open, close, isOpen, shortcutLabel],
  );

  return (
    <SpotlightContext value={value}>
      {children}
      <Spotlight
        open={isOpen}
        scopes={scopes}
        triggerRef={triggerRef}
        seeAllShortcut={isMac ? messages.search.seeAllShortcutMac : messages.search.seeAllShortcutWindows}
        onClose={close}
      />
    </SpotlightContext>
  );
}

export function useSpotlight(): { open(): void; close(): void; isOpen: boolean } {
  const ctx = use(SpotlightContext);
  if (ctx === null) throw new Error('useSpotlight needs a SpotlightProvider above it');
  return { open: ctx.open, close: ctx.close, isOpen: ctx.isOpen };
}

export function useSpotlightShortcutLabel(): string {
  const ctx = use(SpotlightContext);
  if (ctx === null) throw new Error('useSpotlightShortcutLabel needs a SpotlightProvider above it');
  return ctx.shortcutLabel;
}
