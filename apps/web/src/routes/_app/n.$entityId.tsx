import { createFileRoute, notFound, redirect } from '@tanstack/react-router';
import { AppError } from '~/server/errors';
import { entityLocationFn } from '~/server/functions/briefing';

// The only page link a notification carries: it names nothing until the session has been checked.
export const Route = createFileRoute('/_app/n/$entityId')({
  loader: async ({ params }) => {
    let location;
    try {
      location = await entityLocationFn({ data: { entityId: params.entityId } });
    } catch (error) {
      // 422 is a mangled id in a hand-typed link.
      if (error instanceof AppError && (error.status === 404 || error.status === 422)) throw notFound();
      throw error;
    }
    throw redirect({ to: '/s/$spaceSlug/p/$entityId', params: location, replace: true });
  },
});
