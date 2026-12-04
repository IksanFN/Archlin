import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    projects: [
      {
        test: {
          name: 'unit',
          include: ['*.test.ts', 'packages/**/src/**/*.test.ts', 'apps/*/src/**/*.test.ts', 'tooling/**/test/**/*.test.ts'],
          exclude: [
            '**/*.int.test.ts',
            '**/*.search.test.ts',
            '**/*.spike.test.ts',
            '**/node_modules/**',
            'tooling/eslint-config/test/fixtures/**',
          ],
        },
      },
      {
        test: {
          name: 'integration',
          include: ['packages/**/src/**/*.int.test.ts', 'apps/*/src/**/*.int.test.ts'],
          globalSetup: ['./packages/testing/src/db/global-setup.ts'],
          testTimeout: 60_000,
          hookTimeout: 180_000,
        },
      },
      {
        test: {
          name: 'search',
          include: ['packages/**/src/**/*.search.test.ts'],
          globalSetup: ['./packages/testing/src/db/global-setup.ts'],
          testTimeout: 600_000,
          hookTimeout: 600_000,
        },
      },
      {
        test: {
          name: 'spike',
          include: ['packages/**/src/**/*.spike.test.ts'],
          testTimeout: 600_000,
        },
      },
    ],
  },
});
