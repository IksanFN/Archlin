import { createFileRoute, notFound, redirect } from '@tanstack/react-router';
import { z } from 'zod';
import { ShareConfirmation } from '~/components/capture/share-confirmation';
import { messages } from '~/i18n/id';
import { useServiceWorker } from '~/lib/service-worker';
import { AppError } from '~/server/errors';
import { viewerFn } from '~/server/functions/account';
import { inboxItemFn } from '~/server/functions/capture';

const searchSchema = z.object({
  id: z.uuid().optional().catch(undefined),
  // Measured by the service worker; a retry from the queued page has none.
  ms: z.coerce.number().int().min(0).max(600_000).optional().catch(undefined),
});

// Where a share lands on the phone, outside the app shell so nothing competes with the saved item.
export const Route = createFileRoute('/capture/share_/done')({
  validateSearch: searchSchema,
  beforeLoad: async () => {
    try {
      await viewerFn({ data: {} });
    } catch (error) {
      if (error instanceof AppError && error.status === 401) throw redirect({ to: '/login' });
      throw error;
    }
  },
  loaderDeps: ({ search }) => ({ id: search.id }),
  loader: async ({ deps }) => {
    if (deps.id === undefined) throw notFound();
    try {
      return { item: await inboxItemFn({ data: { inboxItemId: deps.id } }), mobileTitle: messages.capture.done.mobileTitle };
    } catch (error) {
      if (error instanceof AppError && error.status === 404) throw notFound();
      throw error;
    }
  },
  head: () => ({ meta: [{ title: `${messages.capture.done.heading} · ${messages.appName}` }] }),
  component: ShareDonePage,
});

function ShareDonePage() {
  useServiceWorker();
  const { item } = Route.useLoaderData();
  const { ms } = Route.useSearch();
  return <ShareConfirmation key={item.id} item={item} ms={ms} />;
}
