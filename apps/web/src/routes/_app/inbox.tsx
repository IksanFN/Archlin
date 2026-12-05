import { createFileRoute } from '@tanstack/react-router';
import { z } from 'zod';
import { InboxPage } from '~/components/inbox/inbox-page';
import { messages } from '~/i18n/id';

const searchSchema = z.object({
  tab: z.enum(['new', 'snoozed', 'discarded']).default('new').catch('new'),
  item: z.uuid().optional().catch(undefined),
});

// Data loads in the component, so loading and failure have their own views instead of a blank route.
export const Route = createFileRoute('/_app/inbox')({
  validateSearch: searchSchema,
  loader: () => ({ mobileTitle: messages.inbox.title }),
  head: () => ({ meta: [{ title: `${messages.inbox.title} · ${messages.appName}` }] }),
  component: InboxRoute,
});

function InboxRoute() {
  const { tab, item } = Route.useSearch();
  const { viewer } = Route.useRouteContext();
  return <InboxPage tab={tab} itemId={item} timeZone={viewer.timezone} />;
}
