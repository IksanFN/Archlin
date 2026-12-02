import { createFileRoute } from '@tanstack/react-router';
import { SearchPage } from '~/components/search/search-page';
import { messages } from '~/i18n/id';
import { searchPageParamsSchema } from '~/lib/search-params';
import type { SearchPageParams } from '~/lib/search-params';
import { noteTypesFn } from '~/server/functions/note-types';
import { searchScopesFn } from '~/server/functions/search';
import { listSpacesFn } from '~/server/functions/spaces';

export const Route = createFileRoute('/_app/search')({
  validateSearch: (raw: Record<string, unknown>): SearchPageParams => searchPageParamsSchema.parse(raw),
  // Archived spaces stay in the list: their notes are still searchable and a filter must be able to pick them.
  loader: async () => {
    const [scopes, spaces, noteTypes] = await Promise.all([
      searchScopesFn({ data: {} }),
      listSpacesFn({ data: { includeArchived: true } }),
      noteTypesFn({ data: {} }),
    ]);
    return { mobileTitle: messages.search.pageHeading, scopes, spaces, noteTypes };
  },
  head: () => ({ meta: [{ title: `${messages.search.pageHeading} · ${messages.appName}` }] }),
  component: SearchRoute,
});

function SearchRoute() {
  const params = Route.useSearch();
  const { scopes, spaces, noteTypes } = Route.useLoaderData();
  const navigate = Route.useNavigate();
  return (
    <SearchPage
      params={params}
      scopes={scopes}
      spaces={spaces}
      noteTypes={noteTypes}
      onUpdate={(update) => void navigate({ search: update, replace: true })}
    />
  );
}
