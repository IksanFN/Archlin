import { createFileRoute } from '@tanstack/react-router';
import { SystemStatusPage } from '~/components/settings/system-status/system-status-page';
import { messages } from '~/i18n/id';

export const Route = createFileRoute('/_app/settings/system')({
  head: () => ({ meta: [{ title: `${messages.systemStatus.title} · ${messages.appName}` }] }),
  loader: () => ({ mobileTitle: messages.systemStatus.title }),
  component: SystemStatusRoute,
});

function SystemStatusRoute() {
  return <SystemStatusPage />;
}
