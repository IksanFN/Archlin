import { useEffect } from 'react';
import { resyncPush } from './push-client';

export const SERVICE_WORKER_URL = '/sw.js';

function postToWorker(message: Record<string, unknown>): void {
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return;
  const controller = navigator.serviceWorker.controller;
  if (controller) {
    controller.postMessage(message);
    return;
  }
  void navigator.serviceWorker.ready.then((registration) => {
    registration.active?.postMessage(message);
  });
}

export function requestCaptureFlush(): void {
  postToWorker({ type: 'capture.flush' });
}

// The offline queue page borrows the app stylesheet. The dev server serves none under /assets, so nothing is sent there.
function offerShellStylesheet(): void {
  const stylesheet = document.querySelector('link[rel="stylesheet"][href^="/assets/"]')?.getAttribute('href');
  if (stylesheet === null || stylesheet === undefined) return;
  postToWorker({ type: 'capture.cacheShell', stylesheet, theme: document.documentElement.dataset.theme });
}

export function useServiceWorker(): void {
  useEffect(() => {
    if (typeof window === 'undefined' || !('serviceWorker' in navigator)) return;
    let active = true;
    void navigator.serviceWorker
      .register(SERVICE_WORKER_URL, { scope: '/', updateViaCache: 'none' })
      .then(() => navigator.serviceWorker.ready)
      .then(() => {
        if (!active) return;
        offerShellStylesheet();
        requestCaptureFlush();
        // Offline or signed out: the next app start tries again.
        void resyncPush().catch(() => undefined);
      })
      .catch(() => undefined);

    const onOnline = () => requestCaptureFlush();
    window.addEventListener('online', onOnline);
    return () => {
      active = false;
      window.removeEventListener('online', onOnline);
    };
  }, []);
}
