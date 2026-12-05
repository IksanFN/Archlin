import { randomUUID } from 'node:crypto';
import { pdfFixture, PNG_BYTES } from '@archlin/testing/files';
import { expect, request as playwrightRequest, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { createApiToken, postShare } from './helpers/capture';
import { inboxItems, resetAccount } from './helpers/db';
import { filePayload } from './helpers/files';
import { createPage, createSpace, editorOf } from './helpers/knowledge';
import { driveAuthedFlows } from './helpers/drive-flows';
import { ACCOUNT, completeSetup, fillSetupForm, gotoSettled } from './helpers/flows';
import { recordServerFns } from './helpers/server-fn-recorder';
import type { RecordedCall } from './helpers/server-fn-recorder';
import { serverFnId, serverFnNames } from './helpers/server-fn-manifest';

const BASE_URL = 'http://localhost:3100';
// What a browser on another site sends, including the header the CSRF check reads first.
const FOREIGN_HEADERS = { origin: 'https://evil.example', 'sec-fetch-site': 'cross-site' };
const SERVER_ONLY = ['cortex_app', 'set_config(', '@node-rs/argon2', 'TOTP_ENC_KEY', 'pg-boss'];
const FILE_CSP =
  "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; object-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

test.beforeEach(async () => {
  await resetAccount();
});

// The four public server functions, learned by driving the screens as a visitor instead of hard-coding their ids.
async function learnPublicCalls(page: Page): Promise<RecordedCall[]> {
  const recorder = recordServerFns(page);
  await gotoSettled(page, '/setup');
  await fillSetupForm(page, 'bukan-kode-setup');
  await page.getByRole('button', { name: 'Buat akun' }).click();
  await expect(page.getByText('Kode setup tidak cocok.')).toBeVisible();
  // Copied now: the account set-up below also makes signed-in calls, which are not public.
  const setupCalls = [...recorder.calls()];

  await completeSetup(page);
  const cleanContext = await page.context().browser()?.newContext();
  if (cleanContext === undefined) throw new Error('no browser to open a visitor context');
  try {
    const visitor = await cleanContext.newPage();
    const visitorRecorder = recordServerFns(visitor);
    await visitor.goto('/login');
    await visitor.getByLabel('Email').fill(ACCOUNT.email);
    await visitor.getByLabel('Password', { exact: true }).fill('salah-0123456789');
    await visitor.getByRole('button', { name: 'Masuk' }).click();
    await expect(visitor.getByText('Email atau password salah.')).toBeVisible();
    await visitor.goto('/login/totp');
    await visitor.getByLabel('Kode verifikasi').fill('123456');
    await visitor.getByRole('button', { name: 'Verifikasi' }).click();
    // Without a challenge cookie the server answers challenge_expired and the client moves to /login, so the sign-in
    // guard asks for the account state over HTTP as well.
    await expect(visitor).toHaveURL(/alasan=verifikasi-habis/);
    return distinct([...setupCalls, ...visitorRecorder.calls()]);
  } finally {
    await cleanContext.close();
  }
}

// The payload is a seroval tree: an object node lists its keys in p.k and its values in p.v, so adding a key means
// appending to both.
function withExtraKey(body: string): string {
  const root: unknown = JSON.parse(body);
  let added = false;
  const visit = (node: unknown): void => {
    if (typeof node !== 'object' || node === null) return;
    if (Array.isArray(node)) {
      node.forEach(visit);
      return;
    }
    const record = node as Record<string, unknown>;
    const p = record.p as { k?: unknown; v?: unknown } | undefined;
    if (p !== undefined && Array.isArray(p.k) && Array.isArray(p.v) && p.k.includes('email')) {
      p.k.push('extra');
      p.v.push({ t: 1, s: 'unexpected' });
      added = true;
      return;
    }
    Object.values(record).forEach(visit);
  };
  visit(root);
  if (!added) throw new Error('could not find the input object in the recorded payload');
  return JSON.stringify(root);
}

function nameOf(served: ReadonlyMap<string, string>, url: string): string {
  return served.get(serverFnId(url)) ?? `unknown function ${url}`;
}

function namesOf(served: ReadonlyMap<string, string>, calls: readonly RecordedCall[]): string[] {
  return [...new Set(calls.map((call) => nameOf(served, call.url)))].sort();
}

function distinct(calls: readonly RecordedCall[]): RecordedCall[] {
  const byUrl = new Map<string, RecordedCall>();
  for (const call of calls) if (!byUrl.has(call.url)) byUrl.set(call.url, call);
  return [...byUrl.values()];
}

test('server functions reject requests without a session', async ({ page, browser, request }) => {
  // Walks every screen action twice (once as a visitor, once signed in), which is slow in Firefox.
  test.setTimeout(300_000);
  const publicUrls = new Set((await learnPublicCalls(page)).map((call) => call.url));
  expect(publicUrls.size).toBe(4);

  await resetAccount();
  const recorder = recordServerFns(page);
  await driveAuthedFlows(page, browser, request, { signOutAtEnd: true });
  const guarded = distinct(recorder.calls()).filter((call) => !publicUrls.has(call.url));
  const served = serverFnNames();
  const publicNames = new Set([...publicUrls].map((url) => nameOf(served, url)));
  // Every function the build serves behind a session is replayed, so a new one the walk-through never reaches fails here by name.
  expect(namesOf(served, guarded)).toEqual([...new Set(served.values())].filter((name) => !publicNames.has(name)).sort());

  const visitor = await playwrightRequest.newContext({ baseURL: BASE_URL });
  try {
    for (const call of guarded) {
      // A same-origin request, as the browser would send it, so the CSRF check passes and the missing session is what is judged.
      const response = await visitor.fetch(call.url, {
        method: call.method,
        headers: { ...call.headers, origin: BASE_URL },
        data: call.body,
      });
      expect(response.status(), call.url).toBe(401);
    }
  } finally {
    await visitor.dispose();
  }
});

test('server functions reject a foreign origin', async ({ page, browser, request }) => {
  test.setTimeout(300_000);
  const publicCalls = await learnPublicCalls(page);
  await resetAccount();
  const recorder = recordServerFns(page);
  // Signing out at the end records the logout too; the origin check runs before the session check, so a 401 here would
  // mean the request got past it.
  await driveAuthedFlows(page, browser, request, { signOutAtEnd: true });
  const calls = distinct([...publicCalls, ...recorder.calls()]);
  const served = serverFnNames();
  expect(namesOf(served, calls)).toEqual([...new Set(served.values())].sort());

  for (const call of calls) {
    const response = await page.context().request.fetch(call.url, {
      method: call.method,
      // Firefox records its own calls as same-origin, so Sec-Fetch-Site is overridden along with Origin.
      headers: { ...call.headers, ...FOREIGN_HEADERS },
      data: call.body,
    });
    expect(response.status(), call.url).toBe(403);
  }
});

test('rejects unknown input keys', async ({ page }) => {
  await completeSetup(page);
  await page.context().clearCookies();
  const recorder = recordServerFns(page);
  await gotoSettled(page, '/login');
  await page.getByLabel('Email').fill(ACCOUNT.email);
  await page.getByLabel('Password', { exact: true }).fill('salah-0123456789');
  await page.getByRole('button', { name: 'Masuk' }).click();
  await expect(page.getByText('Email atau password salah.')).toBeVisible();

  const login = recorder.calls().find((call) => call.body?.includes('email') === true);
  if (login?.body === undefined || login.body === null) throw new Error('the login call was not recorded');
  const tampered = withExtraKey(login.body);

  const response = await page.context().request.fetch(login.url, {
    method: login.method,
    headers: { ...login.headers, origin: BASE_URL },
    data: tampered,
  });
  expect(response.status()).toBe(422);
});

test('serves a nonce-based csp without violations', async ({ page }) => {
  await page.addInitScript(() => {
    const violations: string[] = [];
    Object.defineProperty(window, '__cspViolations', { value: violations });
    document.addEventListener('securitypolicyviolation', (event) => violations.push(`${event.violatedDirective} ${event.blockedURI}`));
  });

  const visit = async (path: string): Promise<void> => {
    const response = await gotoSettled(page, path);
    const csp = response?.headers()['content-security-policy'] ?? '';
    expect(csp, path).toContain("'nonce-");
    const nonce = /'nonce-([^']+)'/.exec(csp)?.[1];
    expect(nonce, path).toBeDefined();
    const html = (await response?.text()) ?? '';
    const scripts = html.match(/<script\b[^>]*>/g) ?? [];
    expect(scripts.length, path).toBeGreaterThan(0);
    for (const tag of scripts) expect(tag, `${path}: ${tag}`).toContain(`nonce="${nonce}"`);
    await page.waitForLoadState('networkidle');
    const violations = await page.evaluate(() => (window as unknown as { __cspViolations: string[] }).__cspViolations);
    expect(violations, path).toEqual([]);
  };

  await visit('/setup');
  await completeSetup(page);
  await visit('/');
  await visit('/settings/security');
});

test('client bundles contain no server-only code', async ({ page }) => {
  const scriptUrls = new Set<string>();
  page.on('response', (response) => {
    const url = new URL(response.url());
    if (url.origin === BASE_URL && url.pathname.endsWith('.js')) scriptUrls.add(response.url());
  });
  await gotoSettled(page, '/setup');
  await completeSetup(page);
  await gotoSettled(page, '/settings/security');
  await page.waitForLoadState('networkidle');
  expect(scriptUrls.size).toBeGreaterThan(0);

  for (const url of scriptUrls) {
    const source = await (await page.context().request.get(url)).text();
    for (const needle of SERVER_ONLY) expect(source, `${url} contains ${needle}`).not.toContain(needle);
  }
});

test('POST /files without a session answers 401 and with a foreign Origin answers 403', async ({ page }) => {
  await completeSetup(page);
  const visitor = await playwrightRequest.newContext({ baseURL: BASE_URL });
  try {
    const anonymous = await visitor.post('/files', { headers: { origin: BASE_URL }, data: 'x' });
    expect(anonymous.status()).toBe(401);
  } finally {
    await visitor.dispose();
  }
  // The origin check runs before the session check, so a signed-in request from another site is refused all the same.
  const foreign = await page.context().request.post('/files', {
    headers: FOREIGN_HEADERS,
    data: 'x',
  });
  expect(foreign.status()).toBe(403);
});

test('a file response carries the file content security policy', async ({ page }) => {
  await completeSetup(page);
  const { slug } = await createSpace(page, 'Kerja');
  await createPage(page, { space: slug, type: 'Quick Note', title: 'Laporan' });
  await page.getByRole('button', { name: 'Opsi halaman' }).click();
  await page.getByRole('menuitem', { name: 'Lampiran' }).click();
  await page
    .getByRole('complementary', { name: 'Lampiran' })
    .or(page.getByRole('dialog', { name: 'Lampiran' }))
    .locator('input[type="file"]')
    .setInputFiles(filePayload('laporan.pdf', 'application/pdf', pdfFixture('Halo')));
  const href = await editorOf(page).locator('[data-attachment]').getByRole('link', { name: 'Buka' }).getAttribute('href');
  expect(href).toMatch(/^\/files\/[0-9a-f-]{36}$/);

  const response = await page.context().request.get(href ?? '');
  expect(response.status()).toBe(200);
  expect(response.headers()['content-security-policy']).toBe(FILE_CSP);
  expect(response.headers()['x-content-type-options']).toBe('nosniff');
});

test('POST /capture/share without a session answers 401 and from a foreign origin 403', async ({ page }) => {
  await completeSetup(page);
  const share = () => ({ text: 'Dari luar', clientCaptureId: randomUUID() });
  const visitor = await playwrightRequest.newContext({ baseURL: BASE_URL });
  try {
    const anonymous = await visitor.post('/capture/share', { headers: { origin: BASE_URL }, multipart: share() });
    expect(anonymous.status()).toBe(401);
  } finally {
    await visitor.dispose();
  }
  const foreign = await page.context().request.post('/capture/share', { headers: FOREIGN_HEADERS, multipart: share() });
  expect(foreign.status()).toBe(403);
  // The same request from the app itself is accepted, so both refusals are about who sent it.
  const own = await page.context().request.post('/capture/share', { headers: { origin: BASE_URL }, multipart: share() });
  expect(own.status()).toBe(201);
  expect(await inboxItems()).toHaveLength(1);
});

test('the capture API needs a live bearer token and limits each token to sixty requests a minute', async ({ page, request }) => {
  await completeSetup(page);
  const send = (token?: string) =>
    request.post('/api/capture', {
      headers: token === undefined ? {} : { authorization: `Bearer ${token}` },
      data: { text: 'Dari skrip' },
    });

  // Without a Bearer header the request is an ordinary write, so the CSRF check refuses it before any token is read.
  expect((await send()).status()).toBe(403);
  const unknown = await send('bukan-token');
  expect(unknown.status()).toBe(401);
  expect(unknown.headers()['www-authenticate']).toBe('Bearer');

  const revoked = await createApiToken(page, 'Token lama');
  await page.getByRole('button', { name: 'Selesai' }).click();
  await page.getByRole('button', { name: 'Cabut' }).click();
  const confirm = page.getByRole('dialog', { name: 'Cabut “Token lama”?' });
  await confirm.getByRole('button', { name: 'Cabut' }).click();
  await expect(confirm).toBeHidden();
  expect((await send(revoked)).status()).toBe(401);

  // The server clock is frozen, so every request below falls in one window.
  const live = await createApiToken(page, 'Skrip aktif');
  for (let sent = 1; sent <= 60; sent += 1) expect((await send(live)).status(), `request ${sent}`).toBe(201);
  const limited = await send(live);
  expect(limited.status()).toBe(429);
  expect(Number(limited.headers()['retry-after'])).toBeGreaterThan(0);
  expect(await inboxItems()).toHaveLength(60);
});

test('an inbox file response carries the file content security policy', async ({ page }) => {
  await completeSetup(page);
  const { id } = await postShare(page, {
    text: 'Foto struk',
    file: { name: 'struk.png', mimeType: 'image/png', buffer: Buffer.from(PNG_BYTES) },
  });
  await gotoSettled(page, `/inbox?item=${id}`);
  const href = (await page.getByRole('list', { name: 'File' }).getByRole('link').getAttribute('href')) ?? '';
  expect(href).toMatch(/^\/files\/inbox\/[0-9a-f-]{36}$/);

  const response = await page.context().request.get(href);
  expect(response.status()).toBe(200);
  expect(response.headers()['content-security-policy']).toBe(FILE_CSP);
  expect(response.headers()['x-content-type-options']).toBe('nosniff');

  const visitor = await playwrightRequest.newContext({ baseURL: BASE_URL });
  try {
    expect((await visitor.get(href)).status()).toBe(401);
  } finally {
    await visitor.dispose();
  }
});

test('the manifest and service worker script are served from the app origin', async ({ request }) => {
  const manifest = await request.get('/manifest.webmanifest');
  expect(manifest.status()).toBe(200);
  expect(await manifest.json()).toMatchObject({ share_target: { action: '/capture/share', method: 'POST' } });

  const worker = await request.get('/sw.js');
  expect(worker.status()).toBe(200);
  expect(worker.headers()['content-type']).toContain('javascript');
  const source = await worker.text();
  for (const needle of SERVER_ONLY) expect(source, `/sw.js contains ${needle}`).not.toContain(needle);
});
