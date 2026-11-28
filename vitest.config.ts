import { configDefaults, defineConfig } from 'vitest/config';
import { resolve } from 'path';

export default defineConfig({
  test: {
    globals: true,
    setupFiles: ['./vitest.setup.ts'],
    // Cold runs spend ~45s just collecting modules (Next route handlers pull in a lot), which
    // pushed several route tests past the 5s default and made CI flaky. The same tests finish in
    // well under a second once warm — this is startup cost, not slow tests.
    // Playwright owns e2e/.
    exclude: [...configDefaults.exclude, 'e2e/**'],
    testTimeout: 30_000,
    coverage: {
      provider: 'v8',
      reporter: ['text-summary', 'html', 'lcov'],
      include: ['lib/**', 'convex/**', 'app/api/**', 'hooks/**'],
      exclude: ['convex/_generated/**'],
      // Just under the measured floor (lines 72.48, statements 69.31, functions 69.47, branches 59.04)
      // so a regression fails CI without flaking on a one-line swing.
      thresholds: {
        lines: 71,
        statements: 68,
        functions: 68,
        branches: 58,
      },
    },
    env: {
      NEXT_PUBLIC_CONVEX_URL: 'https://test.convex.cloud',
      OPENCODE_API_KEY: 'test-key',
      NEXT_PUBLIC_STACK_PROJECT_ID: 'stack-project',
      NEXT_PUBLIC_STACK_PUBLISHABLE_CLIENT_KEY: 'stack-client',
      STACK_SECRET_SERVER_KEY: 'stack-secret',
      INTEGRATION_TOKEN_SECRET: '12345678901234567890123456789012',
    },
  },
  resolve: {
    alias: {
      '@': resolve(__dirname, './'),
      // Mock server-only to prevent errors in test environment
      'server-only': resolve(__dirname, './__mocks__/server-only.ts'),
    },
  },
});