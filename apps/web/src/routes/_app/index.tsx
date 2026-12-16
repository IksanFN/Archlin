import { Button } from '@archlin/ui/components/button';
import { InlineStatus } from '@archlin/ui/components/inline-status';
import { Skeleton } from '@archlin/ui/components/skeleton';
import { createFileRoute, useNavigate, useRouter } from '@tanstack/react-router';
import type { ErrorComponentProps } from '@tanstack/react-router';
import { useEffect } from 'react';
import { TodayPage } from '~/components/today/today-page';
import { messages } from '~/i18n/id';
import { redirectIfSessionLost } from '~/lib/session-lost';
import { briefingFn } from '~/server/functions/briefing';

export const Route = createFileRoute('/_app/')({
  // The instant is read once on the server and shipped, so the heading cannot differ between server and browser render.
  loader: async () => ({ briefing: await briefingFn({ data: {} }), nowIso: new Date().toISOString() }),
  head: () => ({ meta: [{ title: `${messages.nav.today} · ${messages.appName}` }] }),
  pendingComponent: TodaySkeleton,
  errorComponent: TodayError,
  component: TodayRoute,
});

function TodayRoute() {
  const { viewer } = Route.useRouteContext();
  const { briefing, nowIso } = Route.useLoaderData();
  return <TodayPage briefing={briefing} nowIso={nowIso} viewer={viewer} />;
}

function TodaySkeleton() {
  return (
    <div aria-busy="true" className="flex flex-1 flex-col px-4 pt-6 pb-10 nav:px-12 nav:pt-[88px]">
      <span className="sr-only">{messages.common.loading}</span>
      <div className="mx-auto flex w-full max-w-[640px] flex-col">
        <div className="flex justify-between">
          <Skeleton className="h-7 w-56" />
          <Skeleton className="h-4 w-24" />
        </div>
        <Skeleton className="mt-3 h-[3px]" />
        <Skeleton className="mt-10 h-64 rounded-xl" />
        <div className="mt-12 flex flex-col gap-6">
          {[0, 1, 2].map((row) => (
            <div key={row} className="flex flex-col gap-2">
              <Skeleton className="h-3 w-44" />
              <Skeleton className="h-4 w-80 max-w-full" />
              <Skeleton className="h-3 w-full" />
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

function TodayError({ error }: ErrorComponentProps) {
  const router = useRouter();
  const navigate = useNavigate();
  useEffect(() => {
    redirectIfSessionLost(error, (to) => void navigate({ to }));
  }, [error, navigate]);

  return (
    <div className="flex flex-1 flex-col px-4 pt-6 nav:px-12 nav:pt-[88px]">
      <div className="mx-auto flex w-full max-w-[640px] flex-col items-start gap-4">
        <h1 className="text-title text-fg">{messages.nav.today}</h1>
        <InlineStatus variant="danger" className="self-stretch">
          {messages.today.loadFailed}
        </InlineStatus>
        <Button variant="secondary" onClick={() => void router.invalidate()}>
          {messages.common.retry}
        </Button>
      </div>
    </div>
  );
}
