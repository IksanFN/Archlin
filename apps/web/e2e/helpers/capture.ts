import { randomUUID } from 'node:crypto';
import { expect } from '@playwright/test';
import type { Page } from '@playwright/test';
import { confirmIdentityIfAsked, gotoSettled } from './flows';

export interface ShareFormInput {
  title?: string;
  text?: string;
  url?: string;
  files?: { name: string; mimeType: string; buffer: Buffer }[];
}

// Posts what the service worker posts, for specs that keep the worker blocked.
export async function postShare(
  page: Page,
  input: { text: string; sourceLabel?: string; file?: { name: string; mimeType: string; buffer: Buffer } },
): Promise<{ id: string }> {
  const response = await page.context().request.post('/capture/share', {
    headers: { origin: new URL(page.url()).origin },
    multipart: {
      text: input.text,
      clientCaptureId: randomUUID(),
      ...(input.sourceLabel === undefined ? {} : { sourceLabel: input.sourceLabel }),
      ...(input.file === undefined ? {} : { files: input.file }),
    },
  });
  if (response.status() !== 201) throw new Error(`/capture/share answered ${response.status()}`);
  return (await response.json()) as { id: string };
}

// Returns with the one-time token panel still open.
export async function createApiToken(page: Page, name: string): Promise<string> {
  await gotoSettled(page, '/settings/api-tokens');
  await page.getByRole('button', { name: 'Buat token' }).click();
  const dialog = page.getByRole('dialog', { name: 'Buat token' });
  await dialog.getByLabel('Nama token').fill(name);
  await dialog.getByRole('button', { name: 'Buat token' }).click();
  await confirmIdentityIfAsked(page);
  return (await page.getByTestId('created-token').innerText()).trim();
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

// The offline page is unstyled until the worker has recorded the stylesheet. Polled through expect, because
// waitForFunction takes the promise itself as truthy and returns at once.
export async function waitForShellCache(page: Page): Promise<void> {
  await expect
    .poll(() =>
      page.evaluate(async () => {
        // Opening a database that does not exist yet would create it without the worker's stores.
        if (!(await indexedDB.databases()).some((database) => database.name === 'archlin-capture')) return false;
        return new Promise<boolean>((resolve) => {
          const open = indexedDB.open('archlin-capture');
          open.onerror = () => resolve(false);
          open.onsuccess = () => {
            const db = open.result;
            const read = db.transaction('meta').objectStore('meta').get('stylesheet');
            read.onsuccess = () => {
              db.close();
              resolve(Boolean(read.result));
            };
          };
        });
      }),
    )
    .toBe(true);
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
