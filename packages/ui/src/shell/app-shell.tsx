import { ListIcon } from '@phosphor-icons/react/ssr';
import { useState, useSyncExternalStore } from 'react';
import type { MouseEvent, ReactNode } from 'react';
import { Button } from '../components/button';
import { Sheet, SheetContent, SheetTitle } from '../components/sheet';
import { cn } from '../lib/utils';
import { SkipLink } from './skip-link';
import { ShellContext } from './sidebar';

export const SIDEBAR_COLLAPSED_KEY = 'archlin.sidebar.collapsed';

export const MAIN_ID = 'konten';

export interface AppShellLabels {
  skipToContent: string;
  navigation: string;
  openNavigation: string;
}

export interface AppShellProps {
  sidebar: ReactNode;
  title: string;
  labels: AppShellLabels;
  mobileActions?: ReactNode;
  // Pinned bottom-right below the nav breakpoint, where the sidebar is out of reach.
  floatingAction?: ReactNode;
  children: ReactNode;
}

const collapsedListeners = new Set<() => void>();
// Fallback for a tab whose storage refuses writes, so the toggle still responds.
let unsavedCollapsed: boolean | null = null;

function readCollapsed(): boolean {
  if (unsavedCollapsed !== null) return unsavedCollapsed;
  try {
    return window.localStorage.getItem(SIDEBAR_COLLAPSED_KEY) === '1';
  } catch {
    return false;
  }
}

function writeCollapsed(collapsed: boolean): void {
  try {
    if (collapsed) window.localStorage.setItem(SIDEBAR_COLLAPSED_KEY, '1');
    else window.localStorage.removeItem(SIDEBAR_COLLAPSED_KEY);
    unsavedCollapsed = null;
  } catch {
    unsavedCollapsed = collapsed;
  }
  for (const listener of collapsedListeners) listener();
}

function subscribeCollapsed(onChange: () => void): () => void {
  collapsedListeners.add(onChange);
  const onStorage = (event: StorageEvent): void => {
    if (event.key === SIDEBAR_COLLAPSED_KEY) onChange();
  };
  window.addEventListener('storage', onStorage);
  return () => {
    collapsedListeners.delete(onChange);
    window.removeEventListener('storage', onStorage);
  };
}

function AppShell({ sidebar, title, labels, mobileActions, floatingAction, children }: AppShellProps) {
  const collapsed = useSyncExternalStore(subscribeCollapsed, readCollapsed, () => false);
  const [drawerOpen, setDrawerOpen] = useState(false);

  // A tapped link or nav action inside the drawer moves away; the drawer should not stay open underneath.
  const closeDrawerOnNavigate = (event: MouseEvent<HTMLDivElement>): void => {
    if (event.target instanceof Element && event.target.closest('a[href], [data-nav-action]') !== null) setDrawerOpen(false);
  };

  return (
    <div className={cn('app-shell min-h-dvh nav:grid', collapsed ? 'nav:grid-cols-[72px_1fr]' : 'nav:grid-cols-[300px_1fr]')}>
      <SkipLink label={labels.skipToContent} targetId={MAIN_ID} />

      <aside aria-label={labels.navigation} className="sticky top-0 hidden h-dvh overflow-x-hidden overflow-y-auto bg-surface nav:block">
        <ShellContext
          value={{
            variant: collapsed ? 'rail' : 'full',
            collapse: collapsed ? null : () => writeCollapsed(true),
            expand: collapsed ? () => writeCollapsed(false) : null,
          }}
        >
          {sidebar}
        </ShellContext>
      </aside>

      <div className="shell-column flex min-w-0 flex-col">
        <header className="flex h-14 shrink-0 items-center gap-3 border-b border-line-subtle px-4 nav:hidden">
          <Button variant="icon" size="icon-sm" aria-label={labels.openNavigation} className="bg-transparent hover:bg-overlay" onClick={() => setDrawerOpen(true)}>
            <ListIcon aria-hidden="true" size={20} />
          </Button>
          <span className="min-w-0 flex-1 truncate text-ui font-medium text-fg">{title}</span>
          {mobileActions === undefined ? null : <div className="flex shrink-0 items-center gap-1">{mobileActions}</div>}
        </header>

        <main id={MAIN_ID} tabIndex={-1} className="flex min-h-0 flex-1 flex-col outline-none">
          <div className="shell-content">{children}</div>
          {/* Room to scroll the last row clear of the floating action. */}
          {floatingAction === undefined ? null : <div aria-hidden="true" data-slot="shell-fab-space" className="h-[88px] shrink-0 nav:hidden" />}
          <div data-slot="shell-dock" className="shell-dock relative z-30 shrink-0" />
        </main>
      </div>

      {floatingAction === undefined ? null : (
        <div data-slot="shell-fab" className="fixed right-4 bottom-[calc(16px+env(safe-area-inset-bottom))] z-40 nav:hidden">
          {floatingAction}
        </div>
      )}

      <Sheet open={drawerOpen} onOpenChange={setDrawerOpen}>
        <SheetContent aria-describedby={undefined} onClick={closeDrawerOnNavigate}>
          <SheetTitle>{labels.navigation}</SheetTitle>
          <div className="min-h-0 flex-1 overflow-y-auto">
            <ShellContext value={{ variant: 'drawer', collapse: null, expand: null }}>{sidebar}</ShellContext>
          </div>
        </SheetContent>
      </Sheet>
    </div>
  );
}

export { AppShell };
