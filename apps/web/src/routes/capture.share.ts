import { createFileRoute } from '@tanstack/react-router';
import { captureRouteDeps, handleShareCapture } from '~/server/capture-routes';
import { authedStreamRoute } from '~/server/route-wrappers';

// POST arrives same-origin with the session cookie from the service worker; raw OS shares without it are rejected by CSRF middleware.
export const Route = createFileRoute('/capture/share')({
  server: {
    handlers: {
      POST: authedStreamRoute((args) => handleShareCapture(args, captureRouteDeps())),
    },
  },
});
