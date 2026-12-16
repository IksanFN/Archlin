import { createFileRoute } from '@tanstack/react-router';
import { NotificationsPage } from '~/components/settings/notifications/notifications-page';
import { messages } from '~/i18n/id';

export const Route = createFileRoute('/_app/settings/notifications')({
  head: () => ({ meta: [{ title: `${messages.notificationSettings.title} · ${messages.appName}` }] }),
  component: NotificationsPage,
});
