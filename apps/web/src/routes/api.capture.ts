import { createFileRoute } from '@tanstack/react-router';
import { captureRouteDeps, handleApiCapture } from '~/server/capture-routes';
import { tokenStreamRoute } from '~/server/route-wrappers';

export const Route = createFileRoute('/api/capture')({
  server: {
    handlers: {
      POST: tokenStreamRoute('capture:write', (args) => handleApiCapture(args, captureRouteDeps())),
    },
  },
});
