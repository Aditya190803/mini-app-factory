import { defineConfig } from '@playwright/test';

/**
 * Two servers:
 * - smoke: `next start` on the production build. Public pages only. The e2e
 *   auth seam answers 404 here.
 * - authenticated: `next dev` with MAF_E2E_AUTH=1, a local Convex test
 *   process, and a local OpenAI-compatible stub. No Stack, Convex, or provider
 *   credentials. The seam cannot be enabled on the production server.
 *
 *   bun run build && bun run test:e2e
 *
 * PW_CHANNEL=msedge (or chrome) uses an installed browser instead of Playwright's download.
 */
const port = Number(process.env.E2E_PORT ?? 3100);
const authPort = Number(process.env.E2E_AUTH_PORT ?? 3101);
const aiPort = Number(process.env.E2E_AI_PORT ?? 3199);
const convexPort = Number(process.env.E2E_CONVEX_PORT ?? 3198);
const smokeOrigin = `http://127.0.0.1:${port}`;
const authOrigin = `http://127.0.0.1:${authPort}`;

const placeholderEnv = {
  NEXT_PUBLIC_CONVEX_URL: 'https://placeholder-123.convex.cloud',
  NEXT_PUBLIC_STACK_PROJECT_ID: '00000000-0000-4000-8000-000000000000',
  NEXT_PUBLIC_STACK_PUBLISHABLE_CLIENT_KEY: 'pck_placeholder',
  STACK_SECRET_SERVER_KEY: 'ssk_placeholder',
};

export default defineConfig({
  testDir: './e2e',
  timeout: 30_000,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? 'github' : 'list',
  projects: [
    {
      name: 'smoke',
      testMatch: /smoke\.spec\.ts/,
      use: { baseURL: smokeOrigin },
    },
    {
      name: 'authenticated',
      testMatch: /authenticated\.spec\.ts/,
      fullyParallel: false,
      use: { baseURL: authOrigin },
    },
  ],
  use: {
    channel: process.env.PW_CHANNEL || undefined,
  },
  webServer: [
    {
      command: 'bun scripts/e2e-ai-stub.mjs',
      url: `http://127.0.0.1:${aiPort}/health`,
      reuseExistingServer: !process.env.CI,
      timeout: 30_000,
      env: { E2E_AI_PORT: String(aiPort) },
    },
    {
      command: 'bun scripts/e2e-convex.ts',
      url: `http://127.0.0.1:${convexPort}/health`,
      reuseExistingServer: !process.env.CI,
      timeout: 30_000,
      env: { E2E_CONVEX_PORT: String(convexPort), MAF_E2E_AUTH: '1', NODE_ENV: 'development' },
    },
    {
      command: `bun run start -- --hostname 127.0.0.1 --port ${port}`,
      url: `${smokeOrigin}/api/health`,
      reuseExistingServer: !process.env.CI,
      timeout: 120_000,
      // Same placeholders CI sets on the job. A clean checkout has no .env.local,
      // and next start refuses to boot without them. They are not real credentials.
      env: placeholderEnv,
    },
    {
      command: `bun run dev -- --hostname 127.0.0.1 --port ${authPort}`,
      url: `${authOrigin}/api/e2e/convex`,
      reuseExistingServer: !process.env.CI,
      timeout: 180_000,
      env: {
        ...placeholderEnv,
        MAF_E2E_AUTH: '1',
        E2E_CONVEX_ORIGIN: `http://127.0.0.1:${convexPort}`,
        AI_GATEWAY_BASE_URL: `http://127.0.0.1:${aiPort}/v1`,
        AI_GATEWAY_API_KEY: 'e2e-ai-key',
        AI_GATEWAY_MODEL: 'claude-sonnet-4-6',
      },
    },
  ],
});
