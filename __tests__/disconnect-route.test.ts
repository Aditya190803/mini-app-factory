import { beforeEach, describe, expect, test, vi } from 'vitest';

type Revocation = { provider: string; revoked: boolean; reason?: string };

const convex = vi.hoisted(() => ({ mutation: vi.fn(async (..._args: unknown[]) => 'row-1') }));
const revoke = vi.hoisted(() => ({
  github: vi.fn(async (): Promise<Revocation> => ({ provider: 'github', revoked: true })),
  netlify: vi.fn(async (): Promise<Revocation> => ({ provider: 'netlify', revoked: true })),
  vercel: vi.fn(async (): Promise<Revocation> => ({ provider: 'vercel', revoked: false, reason: 'no_revocation_endpoint' })),
  cloudflare: vi.fn(async (): Promise<Revocation> => ({ provider: 'cloudflare', revoked: true })),
}));

vi.mock('server-only', () => ({}));
vi.mock('@/stack/server', () => ({ stackServerApp: { getUser: vi.fn() } }));
vi.mock('@/lib/convex-server', () => ({ getAuthedConvexClient: vi.fn(async () => convex) }));
vi.mock('@/lib/integrations', () => ({ getIntegrationTokens: vi.fn() }));
vi.mock('@/lib/oauth-revoke', () => ({
  revokeGithubToken: revoke.github,
  revokeNetlifyToken: revoke.netlify,
  revokeVercelToken: revoke.vercel,
  revokeCloudflareToken: revoke.cloudflare,
}));

const { stackServerApp } = await import('@/stack/server');
const { getIntegrationTokens } = await import('@/lib/integrations');

const tokens = {
  githubAccessToken: 'gho_plain',
  netlifyAccessToken: 'nf_plain',
  vercelAccessToken: 'vc_plain',
  cloudflareApiToken: 'cf_plain',
  tokenVersions: {
    github: 'maf1.github',
    netlify: 'maf1.netlify',
    vercel: 'maf1.vercel',
    cloudflare: 'maf1.cloudflare',
  },
};

function post(body: string) {
  return new Request('https://factory.example/api/integrations/disconnect', {
    method: 'POST',
    body,
    headers: { 'Content-Type': 'application/json' },
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  (stackServerApp.getUser as ReturnType<typeof vi.fn>).mockResolvedValue({ id: 'user-1' });
  (getIntegrationTokens as ReturnType<typeof vi.fn>).mockResolvedValue(tokens);
});

describe('POST /api/integrations/disconnect', () => {
  test('rejects anonymous callers and bad payloads', async () => {
    const { POST } = await import('@/app/api/integrations/disconnect/route');
    (stackServerApp.getUser as ReturnType<typeof vi.fn>).mockResolvedValueOnce(null);
    expect((await POST(post('{}'))).status).toBe(401);
    expect((await POST(post('not-json'))).status).toBe(400);
    expect((await POST(post('{"provider":"slack"}'))).status).toBe(400);
    expect(convex.mutation).not.toHaveBeenCalled();
  });

  test('revokes only the named provider and clears with the ciphertext it read', async () => {
    const { POST } = await import('@/app/api/integrations/disconnect/route');
    const response = await POST(post('{"provider":"github"}'));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ success: true });
    expect(revoke.github).toHaveBeenCalledWith('gho_plain');
    expect(revoke.netlify).not.toHaveBeenCalled();
    expect(revoke.cloudflare).not.toHaveBeenCalled();
    expect(convex.mutation.mock.calls[0]?.[1]).toEqual({
      provider: 'github',
      expectedGithubAccessToken: 'maf1.github',
      expectedVercelAccessToken: 'maf1.vercel',
      expectedNetlifyAccessToken: 'maf1.netlify',
      expectedCloudflareApiToken: 'maf1.cloudflare',
    });
  });

  test('still clears locally when revocation fails or the token lookup throws', async () => {
    const { POST } = await import('@/app/api/integrations/disconnect/route');
    revoke.github.mockResolvedValueOnce({ provider: 'github', revoked: false, reason: 'request_failed' });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    expect((await POST(post('{"provider":"all"}'))).status).toBe(200);
    expect(revoke.github).toHaveBeenCalled();
    expect(revoke.netlify).toHaveBeenCalled();
    expect(revoke.vercel).toHaveBeenCalled();
    expect(revoke.cloudflare).toHaveBeenCalled();
    expect(warn).toHaveBeenCalled();

    (getIntegrationTokens as ReturnType<typeof vi.fn>).mockRejectedValueOnce(new Error('convex down'));
    expect((await POST(post('{}'))).status).toBe(200);
    expect(convex.mutation.mock.calls.at(-1)?.[1]).toMatchObject({
      provider: 'all',
      expectedGithubAccessToken: undefined,
    });
    warn.mockRestore();
  });
});
