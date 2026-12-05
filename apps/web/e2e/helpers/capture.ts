import type { Page } from '@playwright/test';

export interface ShareFormInput {
  title?: string;
  text?: string;
  url?: string;
  files?: { name: string; mimeType: string; buffer: Buffer }[];
}

export async function waitForServiceWorker(page: Page): Promise<void> {
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready;
    if (navigator.serviceWorker.controller) return;
    await new Promise<void>((resolve) => {
      navigator.serviceWorker.addEventListener('controllerchange', () => resolve(), { once: true });
    });
  });
}

// Emulates an OS share sheet POST navigation so the service worker intercepts it just like Android WebAPK does.
export async function shareViaForm(page: Page, input: ShareFormInput): Promise<void> {
  await page.evaluate(
    ({ title, text, url }) => {
      document.querySelector('[data-test="e2e-share-form"]')?.remove();
      const form = document.createElement('form');
      form.dataset.test = 'e2e-share-form';
      form.method = 'post';
      form.enctype = 'multipart/form-data';
      form.action = '/capture/share';

      const appendField = (name: string, value: string | undefined) => {
        if (value === undefined) return;
        const field = document.createElement('input');
        field.type = 'hidden';
        field.name = name;
        field.value = value;
        form.appendChild(field);
      };
      appendField('title', title);
      appendField('text', text);
      appendField('url', url);

      const filesInput = document.createElement('input');
      filesInput.type = 'file';
      filesInput.name = 'files';
      filesInput.multiple = true;
      form.appendChild(filesInput);

      document.body.appendChild(form);
    },
    { title: input.title, text: input.text, url: input.url },
  );

  if (input.files && input.files.length > 0) {
    await page.locator('form[data-test="e2e-share-form"] input[name="files"]').setInputFiles(input.files);
  }

  await Promise.all([
    page.waitForURL(/\/capture\/share\/(done|queued)/),
    page.locator('form[data-test="e2e-share-form"]').evaluate((form: HTMLFormElement) => form.submit()),
  ]);
}

// The app offers its stylesheet to the worker after load; the offline page is unstyled until that has landed.
export async function waitForShellCache(page: Page): Promise<void> {
  await page.waitForFunction(async () => (await (await caches.open('archlin-shell-v1')).keys()).some((request) => request.url.endsWith('.css')));
}

export function queuedCaptureCount(page: Page): Promise<number> {
  return page.evaluate(
    () =>
      new Promise<number>((resolve, reject) => {
        const open = indexedDB.open('archlin-capture');
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const db = open.result;
          const count = db.transaction('queue').objectStore('queue').count();
          count.onsuccess = () => {
            db.close();
            resolve(count.result);
          };
          count.onerror = () => reject(count.error);
        };
      }),
  );
}

// Only the worker's own requests fail, which is what an unreachable server looks like to a share.
export async function cutServerOffFromWorker(page: Page): Promise<void> {
  await page
    .context()
    .route('**/capture/share', (route) => (route.request().serviceWorker() ? route.abort('internetdisconnected') : route.continue()));
}

export async function reconnectWorker(page: Page): Promise<void> {
  await page.context().unroute('**/capture/share');
}
