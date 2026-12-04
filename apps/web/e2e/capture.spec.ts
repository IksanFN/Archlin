import { PNG_BYTES } from '@archlin/testing/files';
import { expect, test } from '@playwright/test';
import { shareViaForm, waitForServiceWorker } from './helpers/capture';
import { inboxItems, resetAccount } from './helpers/db';
import { completeSetup } from './helpers/flows';

test.use({ serviceWorkers: 'allow' });

test.beforeEach(async () => {
  await resetAccount();
});

test('a share is stored through the service worker and redirects to the confirmation with its id', async ({ page }) => {
  await completeSetup(page);
  await waitForServiceWorker(page);
  await shareViaForm(page, {
    text: 'Server prod down, mohon cek',
    files: [{ name: 'foto.png', mimeType: 'image/png', buffer: Buffer.from(PNG_BYTES) }],
  });
  await expect(page).toHaveURL(/\/capture\/share\/done\?id=[0-9a-f-]{36}&ms=\d+$/);
  const id = new URL(page.url()).searchParams.get('id');
  expect(await inboxItems()).toEqual([
    expect.objectContaining({ id, sourceAdapter: 'share', rawText: 'Server prod down, mohon cek', files: 1 }),
  ]);
});
