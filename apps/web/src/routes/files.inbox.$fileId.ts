import { createFileRoute } from '@tanstack/react-router';
import { captureRouteDeps, handleInboxFileDownload } from '~/server/capture-routes';
import { authedStreamRoute } from '~/server/route-wrappers';

export const Route = createFileRoute('/files/inbox/$fileId')({
  server: {
    handlers: {
      GET: authedStreamRoute((args) => handleInboxFileDownload(args, captureRouteDeps())),
    },
  },
});
