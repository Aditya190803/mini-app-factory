/// <reference types="vite/client" />
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { convexTest } from 'convex-test';
import schema from '@/convex/schema';
import { api, internal } from '@/convex/_generated/api';

const modules = import.meta.glob('../convex/**/*.ts');

const ALICE = { subject: 'user_alice', email: 'alice@example.com', emailVerified: true };
const BOB = { subject: 'user_bob', email: 'bob@example.com', emailVerified: true };
const ADMIN = { subject: 'user_admin', email: 'admin@example.com', emailVerified: true };
const UNVERIFIED_ADMIN = { subject: 'user_x', email: 'admin@example.com', emailVerified: false };

function setup() {
  return convexTest(schema, modules);
}

beforeEach(() => {
  process.env.MAF_ADMIN_EMAILS = 'admin@example.com';
  delete process.env.MAF_ALERT_WEBHOOK_URL;
  delete process.env.MAF_ALERT_FAILURE_THRESHOLD;
});

async function seedFailures(t: ReturnType<typeof convexTest>, count: number) {
  await t.withIdentity(ALICE).mutation(api.projects.reserveProjectName, {
    projectName: 'notes',
    prompt: 'a notes app',
  });
  await t.run(async (ctx) => {
    const project = await ctx.db.query('projects').first();
    if (!project) throw new Error('project missing');
    for (let index = 0; index < count; index += 1) {
      await ctx.db.insert('generationRuns', {
        projectId: project._id,
        kind: 'build',
        status: 'failed',
        prompt: 'p',
        errorCode: index % 2 === 0 ? 'AI_ERROR' : 'SAVE_FAILED',
        createdAt: Date.now(),
        updatedAt: Date.now(),
      });
    }
  });
}

describe('integration clearing and admin writes', () => {
  test('clears one provider only when the stored ciphertext still matches', async () => {
    const t = setup();
    const alice = t.withIdentity(ALICE);
    await alice.mutation(api.integrations.upsertIntegration, {
      githubAccessToken: 'maf1.github',
      netlifyAccessToken: 'maf1.netlify',
      cloudflareApiToken: 'maf1.cloudflare',
      cloudflareAccountId: 'acct',
    });
    await alice.mutation(api.integrations.clearIntegration, {
      provider: 'github',
      expectedGithubAccessToken: 'maf1.stale',
    });
    const kept = await alice.query(api.integrations.getIntegration, {});
    expect(kept?.githubAccessToken).toBe('maf1.github');

    await alice.mutation(api.integrations.clearIntegration, {
      provider: 'github',
      expectedGithubAccessToken: 'maf1.github',
    });
    const cleared = await alice.query(api.integrations.getIntegration, {});
    expect(cleared?.githubAccessToken).toBeUndefined();
    expect(cleared?.netlifyAccessToken).toBe('maf1.netlify');
    expect(cleared?.cloudflareAccountId).toBe('acct');

    await alice.mutation(api.integrations.clearIntegration, {
      provider: 'cloudflare',
      expectedCloudflareApiToken: 'maf1.cloudflare',
    });
    const dropped = await alice.query(api.integrations.getIntegration, {});
    expect(dropped?.cloudflareApiToken).toBeUndefined();
    expect(dropped?.cloudflareAccountId).toBeUndefined();
    expect(dropped?.netlifyAccessToken).toBe('maf1.netlify');
  });

  test('refreshes only the caller\'s Cloudflare token and ignores a missing row', async () => {
    const t = setup();
    await expect(t.withIdentity(ALICE).mutation(api.integrations.updateCloudflareOAuthToken, {
      cloudflareApiToken: 'maf1.new',
      cloudflareTokenExpiresAt: 123,
    })).rejects.toThrow(/not found/);

    await t.withIdentity(ALICE).mutation(api.integrations.upsertIntegration, { cloudflareApiToken: 'maf1.old' });
    await t.withIdentity(BOB).mutation(api.integrations.upsertIntegration, { cloudflareApiToken: 'maf1.bob' });
    await t.withIdentity(ALICE).mutation(api.integrations.updateCloudflareOAuthToken, {
      cloudflareApiToken: 'maf1.new',
      cloudflareRefreshToken: 'maf1.refresh',
      cloudflareTokenExpiresAt: 456,
    });
    const alice = await t.withIdentity(ALICE).query(api.integrations.getIntegration, {});
    const bob = await t.withIdentity(BOB).query(api.integrations.getIntegration, {});
    expect(alice?.cloudflareApiToken).toBe('maf1.new');
    expect(alice?.cloudflareRefreshToken).toBe('maf1.refresh');
    expect(bob?.cloudflareApiToken).toBe('maf1.bob');
  });

  test('keeps admin config and audit writes behind a verified allowlist', async () => {
    const t = setup();
    await expect(t.withIdentity(UNVERIFIED_ADMIN).mutation(api.aiSettings.upsertAdminModelConfig, {
      configJson: '{"spoofed":true}',
    })).rejects.toThrow(/Forbidden/);
    await expect(t.withIdentity(ALICE).query(api.aiSettings.listAdminAudit, {})).rejects.toThrow(/Forbidden/);

    await t.withIdentity(ADMIN).mutation(api.aiSettings.upsertAdminModelConfig, { configJson: '{"ok":true}' });
    const config = await t.query(api.aiSettings.getAdminModelConfig, {});
    expect(config?.configJson).toBe('{"ok":true}');
    expect(config?.updatedBy).toBe('user_admin');

    await t.withIdentity(ADMIN).mutation(api.aiSettings.addAdminAudit, { action: 'save', detailsJson: '{"a":1}' });
    await t.withIdentity(ADMIN).mutation(api.aiSettings.addAdminAudit, { action: 'save-2', detailsJson: '{}' });
    const one = await t.withIdentity(ADMIN).query(api.aiSettings.listAdminAudit, { limit: 1 });
    expect(one).toHaveLength(1);
    const all = await t.withIdentity(ADMIN).query(api.aiSettings.listAdminAudit, { limit: 10_000 });
    expect(all.length).toBeLessThanOrEqual(200);
    expect(all.length).toBe(2);
  });

  test('does not let one user overwrite another user\'s custom models', async () => {
    const t = setup();
    await t.withIdentity(ALICE).mutation(api.aiSettings.updateUserCustomModels, { customModelsJson: '["alice"]' });
    await t.withIdentity(BOB).mutation(api.aiSettings.updateUserCustomModels, { customModelsJson: '["bob"]' });
    const alice = await t.withIdentity(ALICE).query(api.aiSettings.getForCurrentUser, {});
    const bob = await t.withIdentity(BOB).query(api.aiSettings.getForCurrentUser, {});
    expect(alice?.customModelsJson).toBe('["alice"]');
    expect(bob?.customModelsJson).toBe('["bob"]');
  });
});

describe('failure alerts and the Vercel token migration', () => {
  test('sends a webhook only when the failure count reaches the threshold', async () => {
    const t = setup();
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null, { status: 204 }));
    await seedFailures(t, 4);
    process.env.MAF_ALERT_WEBHOOK_URL = 'https://alerts.example/hook';
    await expect(t.action(internal.alerts.alertOnFailureSpike, {})).resolves.toMatchObject({ sent: false, total: 4 });
    expect(fetchMock).not.toHaveBeenCalled();

    await t.run(async (ctx) => {
      const project = await ctx.db.query('projects').first();
      if (!project) throw new Error('project missing');
      await ctx.db.insert('generationRuns', {
        projectId: project._id,
        kind: 'build',
        status: 'failed',
        prompt: 'p',
        errorCode: 'AI_ERROR',
        createdAt: Date.now(),
        updatedAt: Date.now(),
      });
    });
    await expect(t.action(internal.alerts.alertOnFailureSpike, {})).resolves.toMatchObject({ sent: true, total: 5 });
    const body = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body)) as { text: string };
    expect(fetchMock.mock.calls[0]?.[0]).toBe('https://alerts.example/hook');
    expect(body.text).toContain('5 runs failed');
    expect(body.text).toContain('AI_ERROR');

    delete process.env.MAF_ALERT_WEBHOOK_URL;
    await expect(t.action(internal.alerts.alertOnFailureSpike, {})).resolves.toMatchObject({
      sent: false,
      reason: 'MAF_ALERT_WEBHOOK_URL is not set',
    });
    fetchMock.mockRestore();
  });

  test('drops stored Vercel tokens and leaves the other providers', async () => {
    const t = setup();
    await t.withIdentity(ALICE).mutation(api.integrations.upsertIntegration, {
      githubAccessToken: 'maf1.github',
      vercelAccessToken: 'maf1.vercel',
    });
    await expect(t.mutation(internal.migrations.clearVercelTokens, {})).resolves.toMatchObject({ cleared: 1, done: true });
    const row = await t.withIdentity(ALICE).query(api.integrations.getIntegration, {});
    expect(row?.vercelAccessToken).toBeUndefined();
    expect(row?.githubAccessToken).toBe('maf1.github');
  });
});
