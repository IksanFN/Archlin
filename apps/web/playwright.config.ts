import { fileURLToPath } from 'node:url';
import { defineConfig, devices } from '@playwright/test';

const ORIGIN = 'http://localhost:3100';

// One account and one shared database: specs cannot run side by side.
export default defineConfig({
  testDir: './e2e',
  workers: 1,
  fullyParallel: false,
  retries: 0,
  reporter: [['list'], ['html', { open: 'never' }]],
  // Intercepted SW requests bypass page.route, so only the capture specs opt in.
  use: { baseURL: ORIGIN, locale: 'id-ID', timezoneId: 'Asia/Jakarta', trace: 'retain-on-failure', serviceWorkers: 'block' },
  webServer: {
    command: 'node --env-file=e2e/.env.e2e .output/server/index.mjs',
    url: `${ORIGIN}/health`,
    // --env-file never overrides a variable that is already set, so the files directory comes from here.
    env: {
      ARCHLIN_FILES_DIR: fileURLToPath(new URL('./e2e/.files', import.meta.url)),
      ARCHLIN_MODELS_DIR: fileURLToPath(new URL('../../models/cache', import.meta.url)),
    },
    reuseExistingServer: false,
    timeout: 60_000,
  },
  projects: [
    { name: 'chromium', use: { ...devices['Desktop Chrome'] }, testIgnore: /responsive\.spec\.ts/ },
    { name: 'firefox', use: { ...devices['Desktop Firefox'] }, testIgnore: /responsive\.spec\.ts/ },
    { name: 'mobile', use: { ...devices['Pixel 7'] }, testMatch: /responsive\.spec\.ts/ },
  ],
});
