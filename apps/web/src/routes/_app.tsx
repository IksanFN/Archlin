import { KnowledgeClientProvider } from '@archlin/modules-knowledge/web';
import { Button } from '@archlin/ui/components/button';
import { AppShell } from '@archlin/ui/shell/app-shell';
import { MagnifyingGlassIcon } from '@phosphor-icons/react/ssr';
import { createFileRoute, Outlet, redirect, useLocation, useMatches } from '@tanstack/react-router';
import { AppSidebar } from '~/components/app-sidebar';
import { CaptureFab } from '~/components/capture/capture-fab';
import { QuickNoteProvider } from '~/components/capture/quick-note-provider';
import { SpotlightProvider, useSpotlight } from '~/components/search/spotlight-provider';
import { messages } from '~/i18n/id';
import { knowledgeClient } from '~/lib/knowledge-client';
import { useServiceWorker } from '~/lib/service-worker';
import { AppError } from '~/server/errors';
import { authStateFn } from '~/server/functions/auth';
import { viewerFn } from '~/server/functions/account';

// Every signed-in screen sits under this guard; the server still checks the session on each call (spec 13.4 K2).
export const Route = createFileRoute('/_app')({
  beforeLoad: async () => {
    try {
      return { viewer: await viewerFn({ data: {} }) };
    } catch (error) {
      if (error instanceof AppError && error.status === 401) {
        const { accountExists } = await authStateFn({ data: {} });
        throw redirect({ to: accountExists ? '/login' : '/setup' });
      }
      throw error;
    }
  },
  component: AppLayout,
});

function mobileTitleFromMatches(matches: ReadonlyArray<{ loaderData?: unknown }>, pathname: string): string {
  // Deepest loaded screen wins so a space or page can name the phone header instead of Hari ini / Pengaturan.
  for (let i = matches.length - 1; i >= 0; i -= 1) {
    const data = matches[i]?.loaderData;
    if (typeof data === 'object' && data !== null && 'mobileTitle' in data && typeof data.mobileTitle === 'string') {
      return data.mobileTitle;
    }
  }
  if (pathname.startsWith('/inbox')) return messages.nav.inbox;
  return pathname.startsWith('/settings') ? messages.nav.settings : messages.nav.today;
}

function MobileSearchAction() {
  const { open } = useSpotlight();
  return (
    <Button variant="ghost" aria-label={messages.search.navLabel} className="size-11 px-0 text-fg-secondary" onClick={open}>
      <MagnifyingGlassIcon aria-hidden="true" size={20} />
    </Button>
  );
}

function AppLayout() {
  useServiceWorker();
  const { viewer } = Route.useRouteContext();
  const { pathname } = useLocation();
  const title = mobileTitleFromMatches(useMatches(), pathname);
  return (
    // The provider also keeps knowledge server functions in the client graph so their stable ids are emitted.
    <KnowledgeClientProvider client={knowledgeClient}>
      <SpotlightProvider>
        <QuickNoteProvider>
          <AppShell
            title={title}
            sidebar={<AppSidebar displayName={viewer.displayName} />}
            mobileActions={<MobileSearchAction />}
            floatingAction={<CaptureFab />}
            labels={{
              skipToContent: messages.common.skipToContent,
              navigation: messages.nav.label,
              openNavigation: messages.nav.openNavigation,
            }}
          >
            <Outlet />
          </AppShell>
        </QuickNoteProvider>
      </SpotlightProvider>
    </KnowledgeClientProvider>
  );
}
