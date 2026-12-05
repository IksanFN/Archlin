import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { expectTouchHitArea } from './helpers/a11y';
import { postShare } from './helpers/capture';
import { inboxItems, insertInboxItems, markInboxItemTriaged, pageCount, resetAccount } from './helpers/db';
import { completeSetup, gotoSettled, reloadSettled, signIn } from './helpers/flows';
import { createSpace } from './helpers/knowledge';
import { expectNoSidewaysScroll, expectTextNotClipped } from './helpers/layout';
import { createPageWithBody, embedPending, waitForModelReady } from './helpers/search';
import { advanceClock } from './helpers/totp';

test.beforeEach(async () => {
  await resetAccount();
});

const quickNote = (page: Page) => page.getByRole('dialog', { name: 'Catat cepat' });

async function openQuickNote(page: Page): Promise<void> {
  // The URL changes before the app shell renders, and a key pressed in that gap reaches nobody.
  await expect(page.getByRole('button', { name: 'Catat cepat' })).toBeVisible();
  await page.keyboard.press('Control+Alt+KeyN');
  await expect(quickNote(page).getByLabel('Catatan')).toBeFocused();
}

// Lets the server store the first capture and then loses its answer, which only a stable capture id survives.
async function loseFirstCaptureAnswer(page: Page): Promise<() => boolean> {
  let lost = false;
  await page.route('**/_serverFn/**', async (route) => {
    if (lost || !(route.request().postData() ?? '').includes('clientCaptureId')) return route.continue();
    lost = true;
    await route.fetch();
    return route.abort('connectionreset');
  });
  return () => lost;
}

test('the shortcut opens Catat cepat, Ctrl+Enter saves to the Inbox and the badge counts it', async ({ page }) => {
  await completeSetup(page);
  await openQuickNote(page);
  const dialog = quickNote(page);
  const save = dialog.getByRole('button', { name: 'Simpan' });
  await dialog.getByLabel('Catatan').fill('   ');
  await expect(save).toBeDisabled();
  await dialog.getByLabel('Catatan').fill('Perpanjang domain sebelum Jumat');
  await dialog.getByLabel('URL (opsional)').fill('ftp://x');
  await save.click();
  await expect(dialog.getByText('URL harus diawali http:// atau https://.')).toBeVisible();
  await dialog.getByLabel('URL (opsional)').fill('');
  await dialog.getByLabel('Sumber').fill('Catat cepat · Laptop');
  await page.keyboard.press('Control+Enter');
  await expect(dialog).toBeHidden();
  await expect(page.getByText('Masuk ke Inbox.')).toBeVisible();
  await expect(page.getByRole('link', { name: /Inbox.*1 item belum dirapikan/ })).toBeVisible();
  expect(await inboxItems()).toEqual([
    expect.objectContaining({ sourceAdapter: 'quick', sourceLabel: 'Catat cepat · Laptop', rawText: 'Perpanjang domain sebelum Jumat' }),
  ]);

  // The label is offered again, and the first Escape closes only the list.
  await openQuickNote(page);
  await dialog.getByLabel('Sumber').click();
  await expect(dialog.getByRole('option', { name: 'Catat cepat · Laptop' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dialog.getByRole('listbox')).toBeHidden();
  await expect(dialog).toBeVisible();
  await dialog.getByLabel('Sumber').press('ArrowDown');
  await dialog.getByLabel('Sumber').press('Enter');
  await expect(dialog.getByLabel('Sumber')).toHaveValue('Catat cepat · Laptop');
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
});

test('a failed save keeps the text and saving again stores one item', async ({ page }) => {
  await completeSetup(page);
  const lost = await loseFirstCaptureAnswer(page);
  await openQuickNote(page);
  const dialog = quickNote(page);
  await dialog.getByLabel('Catatan').fill('Rotasi kunci backup');
  await dialog.getByRole('button', { name: 'Simpan' }).click();
  await expect(dialog.getByRole('alert')).toContainText('Belum tersimpan. Teks tetap di sini, coba simpan lagi.');
  expect(lost()).toBe(true);
  await expect(dialog.getByLabel('Catatan')).toHaveValue('Rotasi kunci backup');
  await dialog.getByLabel('Sumber').fill('Ditambahkan setelah gagal');
  await dialog.getByRole('button', { name: 'Simpan' }).click();
  await expect(dialog).toBeHidden();
  expect(await inboxItems()).toEqual([expect.objectContaining({ sourceLabel: 'Ditambahkan setelah gagal' })]);
});

test('saving again after the lost first save was triaged elsewhere closes the dialog', async ({ page }) => {
  await completeSetup(page);
  await loseFirstCaptureAnswer(page);
  await openQuickNote(page);
  const dialog = quickNote(page);
  await dialog.getByLabel('Catatan').fill('Sudah dirapikan di laptop lain');
  await dialog.getByRole('button', { name: 'Simpan' }).click();
  await expect(dialog.getByRole('alert')).toBeVisible();
  const [stored] = await inboxItems();
  if (stored === undefined) throw new Error('the first save should have reached the server');
  await markInboxItemTriaged(stored.id);

  await dialog.getByLabel('Sumber').fill('Label terlambat');
  await dialog.getByRole('button', { name: 'Simpan' }).click();
  await expect(dialog).toBeHidden();
  expect(await inboxItems()).toEqual([expect.objectContaining({ id: stored.id, status: 'triaged', sourceLabel: null })]);
});

test('text edited after a lost answer is saved as a second item instead of conflicting forever', async ({ page }) => {
  await completeSetup(page);
  await loseFirstCaptureAnswer(page);
  await openQuickNote(page);
  const dialog = quickNote(page);
  await dialog.getByLabel('Catatan').fill('Versi pertama');
  await dialog.getByRole('button', { name: 'Simpan' }).click();
  await expect(dialog.getByRole('alert')).toBeVisible();
  await dialog.getByLabel('Catatan').fill('Versi kedua');
  await dialog.getByRole('button', { name: 'Simpan' }).click();
  await expect(dialog.getByRole('alert')).toContainText('Versi sebelumnya sudah masuk Inbox.');
  await dialog.getByRole('button', { name: 'Simpan' }).click();
  await expect(dialog).toBeHidden();
  expect((await inboxItems()).map((item) => item.rawText)).toEqual(['Versi pertama', 'Versi kedua']);
});

test('the floating button opens Catat cepat on a phone width', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await completeSetup(page);
  await page.getByRole('button', { name: 'Catat cepat' }).click();
  await expect(quickNote(page)).toBeVisible();
});

test('a session that ends during Catat cepat brings the note back after sign-in', async ({ page }) => {
  await completeSetup(page);
  await openQuickNote(page);
  const dialog = quickNote(page);
  await dialog.getByLabel('Catatan').fill('Jangan sampai hilang');
  await dialog.getByLabel('Sumber').fill('Catat cepat · Laptop');
  await page.context().clearCookies();
  await dialog.getByRole('button', { name: 'Simpan' }).click();
  await expect(page).toHaveURL(/login/);
  await signIn(page);
  await expect(dialog.getByLabel('Catatan')).toHaveValue('Jangan sampai hilang');
  await expect(dialog.getByLabel('Sumber')).toHaveValue('Catat cepat · Laptop');
  await dialog.getByRole('button', { name: 'Simpan' }).click();
  await expect(dialog).toBeHidden();
  expect(await inboxItems()).toEqual([expect.objectContaining({ rawText: 'Jangan sampai hilang' })]);
  // Once saved, nothing comes back.
  await reloadSettled(page);
  // The shortcut listens once the reloaded page has hydrated.
  await page.waitForLoadState('networkidle');
  await openQuickNote(page);
  await expect(dialog.getByLabel('Catatan')).toHaveValue('');
});

const inboxRows = (page: Page) => page.getByRole('list', { name: 'Daftar Inbox' }).getByRole('listitem');
const tab = (page: Page, name: RegExp) => page.getByRole('tab', { name });

// A load that no navigation starts, such as a dialog's list, is the one no route guard sees.
test('a dialog that loads after the session ended goes to sign-in instead of failing', async ({ page }) => {
  await completeSetup(page);
  await createSpace(page, 'Kerja');
  const { id } = await postShare(page, { text: 'Sesi berakhir' });
  for (const action of ['Jadikan catatan baru', 'Tambahkan ke catatan']) {
    await gotoSettled(page, `/inbox?tab=new&item=${id}`);
    await expect(page.getByRole('button', { name: action }).first()).toBeVisible();
    await page.context().clearCookies();
    await page.getByRole('button', { name: action }).first().click();
    await expect(page).toHaveURL(/\/login/);
    await signIn(page);
  }
});

async function captureQuickly(page: Page, text: string): Promise<void> {
  await openQuickNote(page);
  await quickNote(page).getByLabel('Catatan').fill(text);
  await page.keyboard.press('Control+Enter');
  await expect(quickNote(page)).toBeHidden();
}

test('tabs list items oldest first and move them on snooze, discard and restore', async ({ page }) => {
  await completeSetup(page);
  await insertInboxItems(4);
  await gotoSettled(page, '/inbox');
  await expect(inboxRows(page)).toHaveText([/Tangkapan 1/, /Tangkapan 2/, /Tangkapan 3/, /Tangkapan 4/]);
  await expect(tab(page, /^Baru · 4$/)).toBeVisible();

  const actions = page.getByRole('group', { name: 'Aksi item' });
  await actions.getByRole('button', { name: 'Tunda' }).click();
  await page.getByRole('menuitem', { name: 'Senin depan, 08.00' }).click();
  await expect(tab(page, /^Ditunda · 1$/)).toBeVisible();
  await expect(inboxRows(page)).toHaveCount(3);
  // The selection moves on to the next item.
  await expect(page.getByRole('link', { name: /Tangkapan 2/ })).toHaveAttribute('aria-current', /page|true/);

  await actions.getByRole('button', { name: 'Tunda' }).click();
  await page.getByRole('menuitem', { name: 'Pilih tanggal…' }).click();
  const dateDialog = page.getByRole('dialog', { name: 'Tunda sampai tanggal' });
  const confirm = dateDialog.getByRole('button', { name: 'Tunda sampai tanggal ini' });
  await expect(confirm).toBeDisabled();
  await dateDialog.getByLabel('Tanggal').fill('2030-01-15');
  await confirm.click();
  await expect(tab(page, /^Ditunda · 2$/)).toBeVisible();

  await actions.getByRole('button', { name: 'Buang' }).click();
  await expect(page.getByText('Dibuang. Bisa dipulihkan dari tab Dibuang.')).toBeVisible();
  await expect(tab(page, /^Dibuang · 1$/)).toBeVisible();
  await expect(inboxRows(page)).toHaveText([/Tangkapan 4/]);

  await tab(page, /^Ditunda/).click();
  await expect(inboxRows(page).first()).toContainText('Muncul lagi');
  await expect(inboxRows(page)).toHaveCount(2);

  await tab(page, /^Dibuang/).click();
  await expect(inboxRows(page).first()).toContainText('Dihapus permanen dalam 29 hari');
  await inboxRows(page).first().getByRole('button', { name: 'Pulihkan' }).click();
  await expect(page.getByText('Tidak ada yang dibuang.')).toBeVisible();
  await expect(tab(page, /^Baru · 2$/)).toBeVisible();
});

// A GPU smears a 1px bar scaled up to a tab's width about 20px into the next tab, which layout never sees. Headless
// Chromium paints without a GPU, so this holds the bar to its fix: never scaled up, and on the tab's box.
test('the active tab underline spans that tab and is never scaled up, in both themes', async ({ page }) => {
  await completeSetup(page);
  await postShare(page, { text: 'Satu' });
  await gotoSettled(page, '/inbox');
  for (const theme of ['dark', 'light']) {
    await page.evaluate((value) => {
      document.documentElement.dataset.theme = value;
    }, theme);
    for (const name of [/^Baru/, /^Ditunda/, /^Dibuang/]) {
      await tab(page, name).click();
      await expect
        .poll(
          () =>
            page.getByRole('tablist').evaluate((list) => {
              const active = list.querySelector('[role="tab"][data-state="active"]')?.getBoundingClientRect();
              const bar = list.querySelector(':scope > span[aria-hidden="true"]');
              if (active === undefined || !(bar instanceof HTMLElement)) return 'missing';
              const drawn = bar.getBoundingClientRect();
              const scale = new DOMMatrixReadOnly(getComputedStyle(bar).transform).a;
              const off = Math.max(Math.abs(drawn.left - active.left), Math.abs(drawn.right - active.right));
              return off < 0.5 && scale <= 1 ? 'ok' : `off ${off.toFixed(1)}px, scaleX ${scale.toFixed(2)}`;
            }),
          { message: `${theme} ${String(name)} underline` },
        )
        .toBe('ok');
    }
  }
});

test('more than fifty items show Muat lebih banyak', async ({ page }) => {
  await completeSetup(page);
  await insertInboxItems(51);
  await gotoSettled(page, '/inbox');
  await expect(inboxRows(page)).toHaveCount(50);
  await page.getByRole('button', { name: 'Muat lebih banyak' }).click();
  await expect(inboxRows(page)).toHaveCount(51);
  await expect(page.getByRole('button', { name: 'Muat lebih banyak' })).toBeHidden();
});

test('a change reloads every shown page in one request', async ({ page }) => {
  await completeSetup(page);
  await insertInboxItems(101);
  await gotoSettled(page, '/inbox');
  await page.getByRole('button', { name: 'Muat lebih banyak' }).click();
  await expect(inboxRows(page)).toHaveCount(100);
  await page.getByRole('button', { name: 'Muat lebih banyak' }).click();
  await expect(inboxRows(page)).toHaveCount(101);

  const listCalls: string[] = [];
  page.on('request', (request) => {
    const body = request.postData() ?? '';
    if (request.url().includes('/_serverFn/') && body.includes('"tab"') && body.includes('"offset"')) listCalls.push(body);
  });
  await openQuickNote(page);
  await quickNote(page).getByLabel('Catatan').fill('Satu lagi');
  await page.keyboard.press('Control+Enter');
  await expect(inboxRows(page)).toHaveCount(102);
  expect(listCalls).toHaveLength(1);
});

test('an empty inbox offers Catat cepat', async ({ page }) => {
  await completeSetup(page);
  await gotoSettled(page, '/inbox');
  await expect(page.getByRole('heading', { name: 'Inbox bersih.' })).toBeVisible();
  await page.getByRole('main').getByRole('button', { name: 'Catat cepat' }).click();
  await expect(quickNote(page)).toBeVisible();
  // A capture made from here shows up without a reload.
  await quickNote(page).getByLabel('Catatan').fill('Baru masuk');
  await page.keyboard.press('Control+Enter');
  await expect(inboxRows(page)).toHaveText([/Baru masuk/]);
});

test('on a phone an item opens full screen with a bottom bar instead of the floating button', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await completeSetup(page);
  await insertInboxItems(2);
  await gotoSettled(page, '/inbox');
  const fab = page.getByRole('button', { name: 'Catat cepat' });
  await expect(fab).toBeVisible();
  await page.getByRole('link', { name: /Tangkapan 1/ }).click();
  await expect(page.getByRole('list', { name: 'Daftar Inbox' })).toBeHidden();
  await expect(fab).toBeHidden();
  // The action bar sits on the bottom edge even under a short message.
  const bar = await page.getByRole('group', { name: 'Aksi item' }).boundingBox();
  expect(Math.round((bar?.y ?? 0) + (bar?.height ?? 0))).toBe(844);
  await page.getByRole('group', { name: 'Aksi item' }).getByRole('button', { name: 'Lainnya' }).click();
  await page.getByRole('menuitem', { name: 'Buang' }).click();
  await expect(page.getByText('Tangkapan 2', { exact: true })).toBeVisible();
  await page.getByRole('link', { name: 'Kembali ke Inbox' }).click();
  await expect(inboxRows(page)).toHaveText([/Tangkapan 2/]);
});

test('leaving an item while its action is still running keeps the reader on the list', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await completeSetup(page);
  await insertInboxItems(2);
  await gotoSettled(page, '/inbox');
  await page.getByRole('link', { name: /Tangkapan 1/ }).click();
  await expect(page.getByText('Tangkapan 1', { exact: true })).toBeVisible();
  let slow = false;
  await page.route('**/_serverFn/**', async (route) => {
    if (slow) await new Promise((resolve) => setTimeout(resolve, 1500));
    await route.continue();
  });
  slow = true;
  await page.getByRole('group', { name: 'Aksi item' }).getByRole('button', { name: 'Lainnya' }).click();
  await page.getByRole('menuitem', { name: 'Buang' }).click();
  await page.getByRole('link', { name: 'Kembali ke Inbox' }).click();
  slow = false;
  await expect(page.getByText('Dibuang. Bisa dipulihkan dari tab Dibuang.')).toBeVisible();
  await expect(inboxRows(page)).toHaveText([/Tangkapan 2/]);
  await expect(page).toHaveURL(/\/inbox\?tab=new$/);
});

test('suggestions offer a similar note, flag a likely duplicate and append to it', async ({ page }) => {
  await completeSetup(page);
  const { slug } = await createSpace(page, 'Kerja');
  const body = 'Backup harian database produksi dijalankan pukul dua pagi';
  await createPageWithBody(page, { space: slug, title: 'Jadwal backup', body });
  await waitForModelReady(page);
  await embedPending(page);
  await captureQuickly(page, body);

  await gotoSettled(page, '/inbox');
  const suggestions = page.getByRole('region', { name: 'Mungkin sudah ada catatannya' });
  const duplicate = suggestions.locator('[data-duplicate]');
  await expect(duplicate).toContainText('Kemungkinan duplikat');
  await expect(duplicate).toContainText('Jadwal backup');
  await duplicate.getByRole('button', { name: 'Tambahkan ke sini' }).click();
  await expect(page.getByText('Ditambahkan ke “Jadwal backup”.')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Inbox bersih.' })).toBeVisible();
  expect(await inboxItems()).toEqual([expect.objectContaining({ status: 'triaged' })]);
  await page.getByRole('button', { name: 'Buka catatan' }).click();
  await expect(page.getByRole('textbox', { name: 'Isi halaman' })).toContainText('📥');
});

const newNoteDialog = (page: Page) => page.getByRole('dialog', { name: 'Jadikan catatan baru' });
const itemActions = (page: Page) => page.getByRole('group', { name: 'Aksi item' });

test('Jadikan catatan baru creates the page from its template with the quote and opens it in Kapan dipakai', async ({ page }) => {
  await completeSetup(page);
  const { slug } = await createSpace(page, 'Kerja');
  await openQuickNote(page);
  await quickNote(page).getByLabel('Catatan').fill('[04/12/26 14.05] Rudi: Pindah VPN ke WireGuard');
  await quickNote(page).getByLabel('Sumber').fill('Grup WA Tim Infra');
  await page.keyboard.press('Control+Enter');
  await expect(quickNote(page)).toBeHidden();

  await gotoSettled(page, '/inbox');
  await itemActions(page).getByRole('button', { name: 'Jadikan catatan baru' }).click();
  const dialog = newNoteDialog(page);
  await expect(dialog.getByLabel('Judul')).toHaveValue('Pindah VPN ke WireGuard');
  await dialog.getByLabel('Tipe catatan').selectOption({ label: 'Runbook' });
  await dialog.getByLabel('Judul').fill('  ');
  await dialog.getByRole('button', { name: 'Buat catatan' }).click();
  await expect(dialog.getByRole('alert')).toContainText('Judul wajib diisi.');
  await dialog.getByLabel('Judul').fill('Pindah VPN ke WireGuard');
  await dialog.getByRole('button', { name: 'Buat catatan' }).click();

  await expect(page.getByRole('textbox', { name: 'Kapan dipakai' })).toBeFocused();
  await expect(page).toHaveURL(new RegExp(`/s/${slug}/p/[0-9a-f-]{36}$`));
  const editor = page.getByRole('textbox', { name: 'Isi halaman' });
  await expect(editor.locator('blockquote')).toContainText('Pindah VPN ke WireGuard');
  await expect(editor.getByRole('heading', { name: 'Tujuan' })).toBeVisible();
  await expect(page.getByLabel('Sumber', { exact: true })).toHaveValue('Grup WA Tim Infra');
  expect(await inboxItems()).toEqual([expect.objectContaining({ status: 'triaged' })]);
});

test('a collapsed Kartu Konteks opens for a note made from a capture', async ({ page }) => {
  await completeSetup(page);
  await createSpace(page, 'Kerja');
  await page.evaluate(() => window.localStorage.setItem('archlin.contextCard.collapsed', '1'));
  await captureQuickly(page, 'Catatan dari tangkapan');
  await gotoSettled(page, '/inbox');
  await itemActions(page).getByRole('button', { name: 'Jadikan catatan baru' }).click();
  await newNoteDialog(page).getByRole('button', { name: 'Buat catatan' }).click();
  await expect(page.getByRole('textbox', { name: 'Kapan dipakai' })).toBeFocused();
});

test('Tambahkan ke catatan appends a callout to the chosen page and keeps the Inbox open', async ({ page }) => {
  await completeSetup(page);
  const { slug } = await createSpace(page, 'Kerja');
  const note = await createPageWithBody(page, { space: slug, title: 'Jadwal backup', body: 'Isi awal' });
  await captureQuickly(page, 'Backup dipindah ke jam dua');
  await gotoSettled(page, '/inbox');
  await itemActions(page).getByRole('button', { name: 'Tambahkan ke catatan' }).click();
  const dialog = page.getByRole('dialog', { name: 'Tambahkan ke catatan' });
  const confirm = dialog.getByRole('button', { name: 'Tambahkan', exact: true });
  await expect(dialog.getByRole('option', { name: /Jadwal backup/ })).toBeVisible();
  await expect(confirm).toBeDisabled();
  await dialog.getByRole('combobox', { name: 'Cari catatan tujuan' }).fill('qqqzzz');
  await expect(dialog.getByText('Belum ada catatan yang cocok.')).toBeVisible();
  await dialog.getByRole('combobox', { name: 'Cari catatan tujuan' }).fill('Jadwal');
  await expect(dialog.getByRole('option', { name: /Jadwal backup/ })).toHaveAttribute('aria-selected', 'true');
  await confirm.click();
  await expect(page.getByText('Ditambahkan ke “Jadwal backup”.')).toBeVisible();
  await expect(page).toHaveURL(/\/inbox/);
  await expect(page.getByRole('heading', { name: 'Inbox bersih.' })).toBeVisible();
  await gotoSettled(page, new URL(note.url, 'http://localhost:3100').pathname);
  const editor = page.getByRole('textbox', { name: 'Isi halaman' });
  await expect(editor).toContainText('Isi awal');
  await expect(editor).toContainText('Backup dipindah ke jam dua');
  await expect(editor).toContainText('📥');
});

test('triaging an item another tab already triaged shows a clear message and no second page', async ({ page, context }) => {
  await completeSetup(page);
  await createSpace(page, 'Kerja');
  await captureQuickly(page, 'Satu kali saja');
  await gotoSettled(page, '/inbox');
  const second = await context.newPage();
  await second.goto('/inbox');
  await itemActions(second).getByRole('button', { name: 'Jadikan catatan baru' }).click();
  await expect(newNoteDialog(second).getByLabel('Judul')).toHaveValue('Satu kali saja');

  await itemActions(page).getByRole('button', { name: 'Jadikan catatan baru' }).click();
  await newNoteDialog(page).getByRole('button', { name: 'Buat catatan' }).click();
  await expect(page.getByRole('textbox', { name: 'Kapan dipakai' })).toBeFocused();

  await newNoteDialog(second).getByRole('button', { name: 'Buat catatan' }).click();
  await expect(second.getByText('Item ini sudah dirapikan di tab atau perangkat lain.')).toBeVisible();
  await expect(newNoteDialog(second)).toBeHidden();
  await expect(second.getByRole('heading', { name: 'Inbox bersih.' })).toBeVisible();
  expect(await pageCount()).toBe(1);
});

const LONG_LABEL = 'Grup WhatsApp Tim Infrastruktur dan Operasional Gedung Utama lantai tiga sayap timur Grup WhatsApp Tim Infrastruktur dan';

test('the time a message was sent stays visible beside a long source label or sender', async ({ page }) => {
  await completeSetup(page);
  const { id } = await postShare(page, { text: '[04/12/26 14.05] Rudi: Pindah VPN', sourceLabel: LONG_LABEL.slice(0, 120) });
  await gotoSettled(page, `/inbox?item=${id}`);
  await expectTextNotClipped(page.getByRole('article').locator('header'), '14.05');

  await page.setViewportSize({ width: 390, height: 844 });
  const long = await postShare(page, { text: '[04/12/26 14.07] Rudi Hartono Wijaya Kusuma Negara Sosrokartono: Siap' });
  await gotoSettled(page, `/capture/share/done?id=${long.id}`);
  await expectTextNotClipped(page.getByRole('main'), '14.07');
});

test.describe('under a coarse pointer', () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 1440, height: 900 } });
  const phone = { width: 390, height: 844 };

  test('a source label without break points wraps in the suggestion list', async ({ page }) => {
    await completeSetup(page);
    await insertInboxItems(1, { label: 'L'.repeat(120) });
    await page.setViewportSize(phone);
    await gotoSettled(page, '/');
    await page.getByRole('button', { name: 'Catat cepat' }).click();
    await quickNote(page).getByLabel('Sumber').click();
    await expect(quickNote(page).getByRole('option')).toHaveCount(1);
    await expectNoSidewaysScroll(quickNote(page).getByRole('listbox'), 'source suggestions');
  });

  test('the action in a toast has a 44px hit area', async ({ page }) => {
    await completeSetup(page);
    await insertInboxItems(2);
    await page.setViewportSize(phone);
    await gotoSettled(page, '/inbox');
    await page.getByRole('link', { name: /Tangkapan 1/ }).click();
    await itemActions(page).getByRole('button', { name: 'Lainnya' }).click();
    await page.getByRole('menuitem', { name: 'Buang' }).click();
    const toast = page.locator('[data-sonner-toast]').filter({ hasText: 'Dibuang.' });
    await expect(toast).toBeVisible();
    // The toast slides in; its box is only final once that has finished.
    await page.waitForTimeout(600);
    await expectTouchHitArea(toast.getByRole('button', { name: 'Pulihkan' }), 'toast action');
  });

  test('a child page sits one step in from the space root in the parent picker', async ({ page }) => {
    await completeSetup(page);
    const { slug } = await createSpace(page, 'Kerja');
    await createPageWithBody(page, { space: slug, title: 'Jadwal backup', body: 'Isi' });
    await insertInboxItems(1);
    await page.setViewportSize(phone);
    await gotoSettled(page, '/inbox');
    await page.getByRole('link', { name: /Tangkapan 1/ }).click();
    await itemActions(page).getByRole('button', { name: 'Jadikan catatan baru' }).click();
    const picker = newNoteDialog(page).getByRole('tree', { name: 'Induk (opsional)' });
    const child = await picker.getByText('Jadwal backup', { exact: true }).boundingBox();
    const root = await picker.getByRole('treeitem', { name: 'Tanpa induk' }).locator('svg').boundingBox();
    const childRow = await picker.getByRole('treeitem', { name: 'Jadwal backup' }).locator('svg').last().boundingBox();
    expect(child).not.toBeNull();
    // Icon to icon: one level of indent plus the chevron column, not a whole second touch target.
    expect((childRow?.x ?? 0) - (root?.x ?? 0)).toBeLessThanOrEqual(48);
  });
});

// Last in the file: it moves the server clock, which stays moved for the rest of the run.
test('a snoozed item comes back to Baru once the server clock passes 08:00', async ({ page, request }) => {
  await completeSetup(page);
  await insertInboxItems(1);
  await gotoSettled(page, '/inbox');
  await page.getByRole('group', { name: 'Aksi item' }).getByRole('button', { name: 'Tunda' }).click();
  await page.getByRole('menuitem', { name: 'Besok, 08.00' }).click();
  await expect(tab(page, /^Ditunda · 1$/)).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Inbox bersih.' })).toBeVisible();
  await advanceClock(request, 48 * 60 * 60 * 1000);
  await reloadSettled(page);
  await expect(inboxRows(page)).toHaveText([/Tangkapan 1/]);
});

// A minified log or a base64 blob has no break points; wrapping it must not freeze the tab.
test('a capture of one unbroken 99,000 character run stays responsive', async ({ page }) => {
  await completeSetup(page);
  await insertInboxItems(1, { text: 'x'.repeat(99_000) });
  const started = Date.now();
  await gotoSettled(page, '/inbox');
  await expect(page.getByRole('group', { name: 'Aksi item' })).toBeVisible();
  await tab(page, /^Dibuang/).click();
  await expect(page.getByRole('heading', { name: 'Tidak ada yang dibuang.' })).toBeVisible();
  expect(Date.now() - started).toBeLessThan(10_000);
});

test('a list that fails to load says so and loads again on retry', async ({ page }) => {
  await completeSetup(page);
  await insertInboxItems(1);
  let broken = true;
  await page.route('**/_serverFn/**', (route) =>
    broken && (route.request().postData() ?? '').includes('"offset"') ? route.abort('connectionreset') : route.continue(),
  );
  await gotoSettled(page, '/inbox');
  await expect(page.getByRole('alert')).toContainText('Inbox gagal dimuat. Periksa koneksi ke server.');
  broken = false;
  await page.getByRole('button', { name: 'Coba lagi' }).click();
  await expect(inboxRows(page)).toHaveText([/Tangkapan 1/]);
});

test('a discarded row stays gone while the list is still reloading', async ({ page }) => {
  await completeSetup(page);
  await insertInboxItems(3);
  await gotoSettled(page, '/inbox');
  await expect(inboxRows(page)).toHaveCount(3);
  let slow = false;
  await page.route('**/_serverFn/**', async (route) => {
    if (slow && (route.request().postData() ?? '').includes('"offset"')) await new Promise((resolve) => setTimeout(resolve, 3000));
    await route.continue();
  });
  slow = true;
  await itemActions(page).getByRole('button', { name: 'Buang' }).click();
  // Past the exit animation but well before the delayed reload answers.
  await page.waitForTimeout(900);
  await expect(inboxRows(page).filter({ hasText: 'Tangkapan 1' })).toHaveCount(0, { timeout: 100 });
});
