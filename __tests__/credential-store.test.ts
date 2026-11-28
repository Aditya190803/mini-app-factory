import { beforeEach, describe, expect, test, vi } from 'vitest';
import { DEFAULT_AI_ADMIN_CONFIG } from '@/lib/ai-admin-config';
import { encryptSecret } from '@/lib/secret-box';

const authed = vi.hoisted(() => ({ query: vi.fn(), mutation: vi.fn() }));
const pub = vi.hoisted(() => ({ query: vi.fn() }));
const refresh = vi.hoisted(() => vi.fn());

vi.mock('@/lib/convex-server', () => ({
  getAuthedConvexClient: vi.fn(async () => authed),
  getPublicConvexClient: vi.fn(() => pub),
}));
vi.mock('@/lib/cloudflare-oauth', () => ({
  refreshCloudflareAccessToken: refresh,
}));

import { getIntegrationStatus, getIntegrationTokens, upsertIntegrationTokens } from '@/lib/integrations';
import {
  addAIAdminAudit,
  getGlobalAdminModelConfig,
  getPersistedAISettings,
  listAIAdminAudit,
  saveGlobalAdminModelConfig,
  savePersistedAISettings,
  saveUserCustomModels,
} from '@/lib/ai-settings-store';

beforeEach(() => {
  authed.query.mockReset();
  authed.mutation.mockReset();
  pub.query.mockReset();
  refresh.mockReset();
});

describe('integration tokens', () => {
  test('encrypts tokens before they are written and decrypts them on read', async () => {
    authed.query.mockResolvedValue({
      githubAccessToken: encryptSecret('gh-plain'),
      netlifyAccessToken: 'maf1.not-a-real-envelope',
      cloudflareApiToken: encryptSecret('cf-plain'),
      cloudflareAccountId: 'acct',
      cloudflareTokenExpiresAt: Date.now() + 60 * 60 * 1000,
    });

    const tokens = await getIntegrationTokens();
    expect(tokens?.githubAccessToken).toBe('gh-plain');
    expect(tokens?.netlifyAccessToken).toBeUndefined();
    expect(tokens?.cloudflareApiToken).toBe('cf-plain');
    expect(tokens?.tokenVersions.github).toMatch(/^maf1\./);
    expect(refresh).not.toHaveBeenCalled();

    const status = await getIntegrationStatus();
    expect(status).toMatchObject({ githubConnected: true, netlifyConnected: false, cloudflareConnected: true });
  });

  test('refreshes an expiring Cloudflare token and stores the new ciphertext', async () => {
    authed.query.mockResolvedValue({
      cloudflareApiToken: encryptSecret('cf-old'),
      cloudflareRefreshToken: encryptSecret('cf-refresh'),
      cloudflareTokenExpiresAt: Date.now() - 1_000,
      cloudflareAccountId: 'acct',
    });
    refresh.mockResolvedValue({
      accessToken: 'cf-new',
      refreshToken: 'cf-refresh-2',
      expiresAt: Date.now() + 3_600_000,
      scope: 'workers:write',
    });

    const tokens = await getIntegrationTokens();
    expect(tokens?.cloudflareApiToken).toBe('cf-new');
    const written = authed.mutation.mock.calls[0]?.[1] as { cloudflareApiToken: string; cloudflareRefreshToken: string };
    expect(written.cloudflareApiToken).toMatch(/^maf1\./);
    expect(written.cloudflareApiToken).not.toContain('cf-new');
    const { decryptSecret } = await import('@/lib/secret-box');
    expect(decryptSecret(written.cloudflareRefreshToken)).toBe('cf-refresh-2');
  });

  test('a failed refresh does not return the expired access token', async () => {
    authed.query.mockResolvedValue({
      cloudflareApiToken: encryptSecret('cf-old'),
      cloudflareRefreshToken: encryptSecret('cf-refresh'),
      cloudflareTokenExpiresAt: Date.now(),
    });
    refresh.mockRejectedValue(new Error('invalid_grant'));
    await expect(getIntegrationTokens()).rejects.toThrow(/invalid_grant/);
    expect(authed.mutation).not.toHaveBeenCalled();
  });

  test('never writes a plaintext provider token', async () => {
    await upsertIntegrationTokens({
      githubAccessToken: 'gh-plain',
      cloudflareApiToken: 'cf-plain',
      cloudflareAccountId: 'acct',
      cloudflareAccountName: 'Acct',
    });
    const args = authed.mutation.mock.calls[0]?.[1] as { githubAccessToken: string; cloudflareApiToken: string };
    expect(args.githubAccessToken).toMatch(/^maf1\./);
    expect(args.cloudflareApiToken).not.toContain('cf-plain');
    expect(JSON.stringify(args)).not.toContain('gh-plain');
  });

  test('reports no connections when the user has no row', async () => {
    authed.query.mockResolvedValue(null);
    await expect(getIntegrationTokens()).resolves.toBeNull();
    await expect(getIntegrationStatus()).resolves.toMatchObject({
      githubConnected: false,
      cloudflareConnected: false,
    });
  });
});

describe('AI settings store', () => {
  test('defaults when the user has no row', async () => {
    authed.query.mockResolvedValue(null);
    await expect(getPersistedAISettings()).resolves.toEqual({
      adminConfig: DEFAULT_AI_ADMIN_CONFIG,
      byokConfig: {},
      byokUnreadable: false,
      customModels: {},
    });
  });

  test('decrypts BYOK keys and flags a blob that no longer authenticates', async () => {
    authed.query.mockResolvedValue({
      adminConfigJson: JSON.stringify(DEFAULT_AI_ADMIN_CONFIG),
      byokConfigJson: encryptSecret(JSON.stringify({ opencode: 'user-key', ignored: 1 })),
      customModelsJson: JSON.stringify({ opencode: ['deepseek-v4-flash-free'] }),
    });
    await expect(getPersistedAISettings()).resolves.toMatchObject({
      byokConfig: { opencode: 'user-key' },
      byokUnreadable: false,
      customModels: { opencode: ['deepseek-v4-flash-free'] },
    });

    authed.query.mockResolvedValue({ byokConfigJson: 'maf1.tampered' });
    await expect(getPersistedAISettings()).resolves.toMatchObject({ byokConfig: {}, byokUnreadable: true });
  });

  test('encrypts BYOK on save and does not send an actor id for the global config', async () => {
    await savePersistedAISettings({
      adminConfig: DEFAULT_AI_ADMIN_CONFIG,
      byokConfig: { gateway: 'gw-key' },
      customModels: { gateway: ['claude-sonnet-4-6'] },
    });
    const saved = authed.mutation.mock.calls[0]?.[1] as { byokConfigJson: string };
    expect(saved.byokConfigJson).toMatch(/^maf1\./);
    expect(saved.byokConfigJson).not.toContain('gw-key');

    pub.query.mockResolvedValue(null);
    await expect(getGlobalAdminModelConfig()).resolves.toEqual(DEFAULT_AI_ADMIN_CONFIG);
    expect(authed.query).not.toHaveBeenCalled();

    pub.query.mockRejectedValue(new Error('convex down'));
    await expect(getGlobalAdminModelConfig()).resolves.toEqual(DEFAULT_AI_ADMIN_CONFIG);

    await saveGlobalAdminModelConfig({ config: DEFAULT_AI_ADMIN_CONFIG, updatedBy: 'spoofed' });
    expect(authed.mutation.mock.calls.at(-1)?.[1]).not.toHaveProperty('updatedBy');
  });

  test('saves custom models and reads the admin audit log', async () => {
    await saveUserCustomModels({ customModels: { opencode: ['not-a-free-model', 'big-pickle'] } });
    const written = authed.mutation.mock.calls[0]?.[1] as { customModelsJson: string };
    expect(JSON.parse(written.customModelsJson)).toEqual({ opencode: ['big-pickle'] });

    await addAIAdminAudit({ action: 'models.update', details: { provider: 'gateway' } });
    expect(authed.mutation.mock.calls.at(-1)?.[1]).toMatchObject({
      action: 'models.update',
      detailsJson: JSON.stringify({ provider: 'gateway' }),
    });

    authed.query.mockResolvedValue([{ action: 'models.update' }]);
    await expect(listAIAdminAudit({ limit: 10 })).resolves.toEqual([{ action: 'models.update' }]);
    authed.query.mockResolvedValue(null);
    await expect(listAIAdminAudit({})).resolves.toEqual([]);
  });
});
