import { createFileRoute } from '@tanstack/react-router';
import { ApiTokensPage } from '~/components/settings/api-tokens/api-tokens-page';
import { ReauthProvider } from '~/components/settings/reauth-dialog';
import { messages } from '~/i18n/id';

export const Route = createFileRoute('/_app/settings/api-tokens')({
  head: () => ({ meta: [{ title: `${messages.settings.apiTokens.title} · ${messages.appName}` }] }),
  component: ApiTokensRoute,
});

function ApiTokensRoute() {
  const { viewer } = Route.useRouteContext();
  return (
    <ReauthProvider totpEnabled={viewer.totpEnabled}>
      <ApiTokensPage timeZone={viewer.timezone} />
    </ReauthProvider>
  );
}
