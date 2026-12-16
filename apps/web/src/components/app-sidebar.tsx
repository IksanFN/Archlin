import { NavAction, NavItem } from '@archlin/ui/shell/nav-item';
import { ShellContext, Sidebar, SidebarHeader } from '@archlin/ui/shell/sidebar';
import { GearSixIcon, MagnifyingGlassIcon, SunHorizonIcon, TrayIcon } from '@phosphor-icons/react/ssr';
import { useLocation } from '@tanstack/react-router';
import { use, useCallback, useEffect } from 'react';
import { CaptureField } from '~/components/capture/capture-field';
import { FavoritesSection } from '~/components/favorites-section';
import { useSpotlight, useSpotlightShortcutLabel } from '~/components/search/spotlight-provider';
import { SpaceTree } from '~/components/space-tree/space-tree';
import { messages } from '~/i18n/id';
import { subscribeTreeMutation } from '~/lib/tree-sync';
import { useAsyncData } from '~/lib/use-async-data';
import { useBriefingBadge } from '~/lib/use-briefing-badge';
import { useInboxBadge } from '~/lib/use-inbox-badge';
import { favoritesFn } from '~/server/functions/tree';
import { AccountMenu } from './account-menu';

export function AppSidebar({ displayName }: { displayName: string }) {
  const { pathname } = useLocation();
  const { variant } = use(ShellContext);
  const { open: openSpotlight, isOpen: spotlightOpen } = useSpotlight();
  const shortcutLabel = useSpotlightShortcutLabel();
  const loadFavorites = useCallback(() => favoritesFn({ data: {} }), []);
  const favorites = useAsyncData(loadFavorites);
  const inbox = useInboxBadge();
  const waiting = inbox !== null && inbox.count > 0 ? inbox : null;
  const briefing = useBriefingBadge();
  const remaining = briefing?.remaining ?? 0;

  useEffect(() => subscribeTreeMutation(favorites.reload), [favorites.reload]);

  return (
    <Sidebar>
      <SidebarHeader name={messages.productName} hideLabel={messages.nav.hideSidebar} showLabel={messages.nav.showSidebar} />
      <nav aria-label={messages.nav.label} className="flex flex-1 flex-col gap-1">
        <NavItem
          to="/"
          icon={SunHorizonIcon}
          label={messages.nav.today}
          {...(remaining === 0
            ? {}
            : { meta: new Intl.NumberFormat('id-ID').format(remaining), metaLabel: messages.nav.todayRemaining(remaining) })}
          selected={pathname === '/'}
        />
        <NavItem
          to="/inbox"
          icon={TrayIcon}
          label={messages.nav.inbox}
          {...(waiting === null
            ? {}
            : {
                meta: new Intl.NumberFormat('id-ID').format(waiting.count),
                metaTone: waiting.aging ? ('attention' as const) : ('default' as const),
                metaLabel: messages.nav.inboxUnsorted(waiting.count),
              })}
          selected={pathname === '/inbox'}
        />
        <NavAction
          icon={MagnifyingGlassIcon}
          label={messages.search.navLabel}
          meta={shortcutLabel}
          selected={spotlightOpen}
          onSelect={openSpotlight}
        />
        {variant === 'rail' ? null : (
          <>
            {favorites.state.status === 'ready' ? <FavoritesSection items={favorites.state.data} /> : null}
            <SpaceTree />
          </>
        )}
        <div className="mt-auto flex flex-col gap-1 pt-6">
          <CaptureField />
          <NavItem
            to="/settings/security"
            icon={GearSixIcon}
            label={messages.nav.settings}
            selected={pathname.startsWith('/settings')}
          />
        </div>
      </nav>
      <AccountMenu displayName={displayName} />
    </Sidebar>
  );
}
