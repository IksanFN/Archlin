import type { SearchService } from '@archlin/platform/server';

// For suites about the inbox itself, where nothing is ever suggested.
export const noRelatedSearch: Pick<SearchService, 'related'> = {
  related: async () => ({ items: [], degraded: [] }),
};
