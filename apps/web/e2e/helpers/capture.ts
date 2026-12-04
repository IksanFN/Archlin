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
