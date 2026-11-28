import { beforeEach, describe, expect, test, vi } from 'vitest';
import type { ProjectMetadata } from '@/lib/project-metadata';

const projects = vi.hoisted(() => ({
  getProjectCloudflareEnvVars: vi.fn(),
  updateCloudflareProjectConfig: vi.fn(async (_update: {
    cloudflareResourcesJson?: string;
    deploymentUrl?: string;
    cloudflarePreviewUrl?: string;
    cloudflarePreviewProjectName?: string;
  }) => undefined),
}));
const cloudflare = vi.hoisted(() => ({
  ensureCloudflarePagesProject: vi.fn(async () => ({ subdomain: 'demo-app-xyz.pages.dev' })),
  configureCloudflarePagesProject: vi.fn(async () => undefined),
  applyCloudflareD1Migrations: vi.fn(async () => undefined),
  deployCloudflarePages: vi.fn(async () => ({ id: 'dep-1', url: 'https://dep.pages.dev' })),
}));
const provision = vi.hoisted(() => vi.fn());
const deployWorkers = vi.hoisted(() => vi.fn());

vi.mock('@/lib/projects', () => projects);
vi.mock('@/lib/cloudflare', async () => {
  const actual = await vi.importActual<typeof import('@/lib/cloudflare')>('@/lib/cloudflare');
  return { ...actual, ...cloudflare };
});
vi.mock('@/lib/cloudflare-resources', async () => {
  const actual = await vi.importActual<typeof import('@/lib/cloudflare-resources')>('@/lib/cloudflare-resources');
  return { ...actual, provisionCloudflareResources: provision };
});
vi.mock('@/lib/cloudflare-workers', () => ({ deployCloudflareWorkers: deployWorkers }));

import { encryptSecret } from '@/lib/secret-box';
import {
  cloudflareEnvVarsContext,
  cloudflarePagesUrl,
  deployProjectToCloudflare,
  readCloudflareEnvVars,
} from '@/lib/cloudflare-deploy';

const project = (extra: Partial<ProjectMetadata> = {}): ProjectMetadata => ({
  name: 'demo-app',
  prompt: 'a notes app',
  createdAt: 1,
  status: 'completed',
  ...extra,
});

beforeEach(() => {
  vi.clearAllMocks();
  provision.mockImplementation(async (params: { state: unknown }) => params.state);
  deployWorkers.mockImplementation(async (params: { state: unknown }) => params.state);
});

describe('Cloudflare env vars', () => {
  test('reads a blob only with the project it was bound to', () => {
    const encrypted = encryptSecret(
      JSON.stringify({ API_KEY: 'secret', COUNT: 3, EMPTY: null }),
      cloudflareEnvVarsContext('demo-app')
    );
    expect(readCloudflareEnvVars(encrypted, 'demo-app')).toEqual({ API_KEY: 'secret' });
    expect(readCloudflareEnvVars(encrypted, 'other-app')).toEqual({});
    expect(readCloudflareEnvVars(encryptSecret('[]', cloudflareEnvVarsContext('demo-app')), 'demo-app')).toEqual({});
    expect(readCloudflareEnvVars(null, 'demo-app')).toEqual({});
    expect(readCloudflareEnvVars('not-json', 'demo-app')).toEqual({});
  });

  test('builds the pages.dev URL from the subdomain Cloudflare reports', () => {
    expect(cloudflarePagesUrl('demo-app')).toBe('https://demo-app.pages.dev');
    expect(cloudflarePagesUrl('demo-app', 'demo-app-xyz.pages.dev')).toBe('https://demo-app-xyz.pages.dev');
  });
});

describe('deployProjectToCloudflare', () => {
  test('rejects an unusable project name before creating anything', async () => {
    await expect(deployProjectToCloudflare({
      token: 'token',
      accountId: 'acct',
      project: project({ name: '---' }),
      files: [],
    })).rejects.toThrow(/invalid/);
    expect(cloudflare.ensureCloudflarePagesProject).not.toHaveBeenCalled();
  });

  test('rejects a new destructive migration and a rewritten applied one', async () => {
    await expect(deployProjectToCloudflare({
      token: 'token',
      accountId: 'acct',
      project: project(),
      files: [{ path: 'migrations/0001_init.sql', content: 'DROP TABLE users;' }],
    })).rejects.toThrow(/needs manual review/);
    expect(cloudflare.deployCloudflarePages).not.toHaveBeenCalled();

    const original = 'CREATE TABLE notes (id INTEGER);';
    const { blake3 } = await import('@noble/hashes/blake3');
    const hash = Buffer.from(blake3(new TextEncoder().encode(original))).toString('hex');
    await expect(deployProjectToCloudflare({
      token: 'token',
      accountId: 'acct',
      project: project({
        cloudflareResourcesJson: JSON.stringify({
          version: 1,
          d1: { DB: { id: 'db-1', name: 'demo-app-db' } },
          migrationHashes: { 'migrations/0001_init.sql': hash },
        }),
      }),
      files: [{ path: 'migrations/0001_init.sql', content: 'CREATE TABLE notes (id INTEGER, extra TEXT);' }],
    })).rejects.toThrow(/Applied migration was modified/);
  });

  test('deploys production with project-bound env vars and applies a safe migration', async () => {
    projects.getProjectCloudflareEnvVars.mockResolvedValue(encryptSecret(
      JSON.stringify({ API_KEY: 'secret' }),
      cloudflareEnvVarsContext('demo-app')
    ));
    provision.mockImplementation(async (params: { state: { d1?: Record<string, { id: string; name: string }> } }) => ({
      ...params.state,
      d1: { DB: { id: 'db-1', name: 'demo-app-db' } },
    }));

    const result = await deployProjectToCloudflare({
      token: 'token',
      accountId: 'acct',
      project: project(),
      allowResourceCreation: false,
      files: [
        { path: 'index.html', content: '<h1>Hi</h1>' },
        { path: '_worker.js', content: 'export default { fetch() { return new Response("ok") } }' },
        {
          path: 'cloudflare.json',
          content: JSON.stringify({
            version: 1,
            bindings: { d1: [{ binding: 'DB', name: 'notes', migrations: 'migrations' }] },
            workers: [{ name: 'api', source: '_worker.js' }],
          }),
        },
        { path: 'migrations/0001_init.sql', content: 'CREATE TABLE notes (id INTEGER);' },
      ],
    });

    expect(result).toMatchObject({
      deploymentId: 'dep-1',
      deploymentUrl: 'https://demo-app-xyz.pages.dev',
      d1DatabaseId: 'db-1',
    });
    expect(provision).toHaveBeenCalledWith(expect.objectContaining({ allowCreate: false }));
    expect(deployWorkers).toHaveBeenCalledWith(expect.objectContaining({
      secrets: { API_KEY: 'secret' },
      allowCreate: false,
    }));
    expect(cloudflare.configureCloudflarePagesProject).toHaveBeenCalledWith(expect.objectContaining({
      envVars: { API_KEY: 'secret' },
    }));
    expect(cloudflare.applyCloudflareD1Migrations).toHaveBeenCalledOnce();
    const persisted = projects.updateCloudflareProjectConfig.mock.calls.map((call) => call[0]);
    expect(persisted.some((patch) => typeof patch.cloudflareResourcesJson === 'string' && patch.cloudflareResourcesJson.includes('migrationHashes'))).toBe(true);
    expect(persisted.some((patch) => patch.deploymentUrl === 'https://demo-app-xyz.pages.dev')).toBe(true);
  });

  test('suffixes preview resources and does not read production env vars', async () => {
    provision.mockImplementation(async (params: {
      state: object;
      manifest: { bindings: { kv: Array<{ binding: string; name: string }> } };
    }) => ({
      ...params.state,
      kv: Object.fromEntries(params.manifest.bindings.kv.map((item) => [item.binding, { id: 'kv-1', name: item.name }])),
    }));

    const result = await deployProjectToCloudflare({
      token: 'token',
      accountId: 'acct',
      project: project(),
      target: 'preview',
      files: [
        { path: 'index.html', content: '<h1>Hi</h1>' },
        {
          path: 'cloudflare.json',
          content: JSON.stringify({
            version: 1,
            bindings: { kv: [{ binding: 'CACHE', name: 'cache' }] },
          }),
        },
      ],
    });

    expect(projects.getProjectCloudflareEnvVars).not.toHaveBeenCalled();
    const manifest = (provision.mock.calls[0] as [{ manifest: { bindings: { kv: Array<{ name: string }> } } }] | undefined)?.[0].manifest;
    expect(manifest?.bindings.kv[0]?.name).toMatch(/-preview$/);
    expect(result.deploymentUrl).toBe('https://demo-app-xyz.pages.dev');
    const previewPatch = projects.updateCloudflareProjectConfig.mock.calls
      .map((call) => call[0])
      .find((patch) => patch.cloudflarePreviewUrl);
    expect(previewPatch).toMatchObject({
      cloudflarePreviewUrl: 'https://demo-app-xyz.pages.dev',
      cloudflarePreviewProjectName: 'demo-app',
    });
    expect(previewPatch).not.toHaveProperty('deploymentUrl');
  });
});
