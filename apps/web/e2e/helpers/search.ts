import { expect } from '@playwright/test';
import type { Page } from '@playwright/test';
import { createPage, typeInEditor, waitSaved } from './knowledge';

export async function createPageWithBody(
  page: Page,
  opts: { space: string; title: string; body: string },
): Promise<{ entityId: string; url: string }> {
  const created = await createPage(page, { space: opts.space, type: 'Quick Note', title: opts.title });
  await typeInEditor(page, opts.body);
  await waitSaved(page);
  return created;
}

export async function createRunbook(
  page: Page,
  opts: { space: string; title: string; summary: string; body: string },
): Promise<{ entityId: string; url: string }> {
  const created = await createPage(page, { space: opts.space, type: 'Runbook', title: opts.title });
  await page.getByLabel('Ringkasan', { exact: true }).fill(opts.summary);
  await typeInEditor(page, opts.body);
  await waitSaved(page);
  return created;
}

export async function embedPending(page: Page): Promise<void> {
  await expect
    .poll(
      async () => {
        const response = await page.request.post('/__test/search/embed', { data: {} });
        if (!response.ok()) throw new Error(`/__test/search/embed answered ${response.status()}`);
        const body = (await response.json()) as { pending: number };
        return body.pending;
      },
      { timeout: 60_000, intervals: [200, 500, 1000] },
    )
    .toBe(0);
}

export async function setEmbeddingAvailable(page: Page, available: boolean): Promise<void> {
  const response = await page.request.post('/__test/embedding', { data: { available } });
  if (!response.ok()) throw new Error(`/__test/embedding answered ${response.status()}`);
}

export async function waitForModelReady(page: Page): Promise<void> {
  await expect
    .poll(
      async () => {
        const response = await page.request.get('/health');
        if (!response.ok()) return 'unreachable';
        const body = (await response.json()) as { embeddingModel?: string };
        return body.embeddingModel ?? 'unknown';
      },
      { timeout: 60_000, intervals: [500, 1000] },
    )
    .toBe('ready');
}
