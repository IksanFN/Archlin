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
  // The switch lives in the server process, so a test that needs the model must not rely on an earlier test's cleanup.
  await setEmbeddingAvailable(page, true);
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

// Names the query of a searchFn request: its body is the only one that carries both q and scope. TanStack Start
// serializes the POST body as a seroval tree where object keys live in p.k and values in p.v.
export function searchQueryOf(body: string | null): string | null {
  if (body === null || body === '') return null;
  let root: unknown;
  try {
    root = JSON.parse(body);
  } catch {
    return null;
  }
  const visit = (node: unknown): string | null => {
    if (typeof node !== 'object' || node === null) return null;
    if (Array.isArray(node)) {
      for (const item of node) {
        const found = visit(item);
        if (found !== null) return found;
      }
      return null;
    }
    const record = node as Record<string, unknown>;
    const p = record.p as { k?: unknown; v?: unknown } | undefined;
    if (p !== undefined && Array.isArray(p.k) && Array.isArray(p.v) && p.k.includes('q') && p.k.includes('scope')) {
      const index = p.k.indexOf('q');
      const value = p.v[index] as { s?: unknown } | undefined;
      if (typeof value?.s === 'string') return value.s;
    }
    if (typeof record.q === 'string' && 'scope' in record) return record.q;
    for (const child of Object.values(record)) {
      const found = visit(child);
      if (found !== null) return found;
    }
    return null;
  };
  return visit(root);
}

// Adds a tag from the open page's context card and waits for the request that stores it to settle.
export async function tagCurrentPage(page: Page, tag: string): Promise<void> {
  const field = page.getByRole('combobox', { name: 'Tag', exact: true });
  await field.fill(tag);
  await field.press('Enter');
  await expect(page.getByRole('button', { name: `Hapus tag ${tag}` })).toBeVisible();
  await waitSaved(page);
  await page.waitForLoadState('networkidle');
}
