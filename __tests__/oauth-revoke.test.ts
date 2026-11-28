import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

const revokeCloudflare = vi.hoisted(() => vi.fn());

vi.mock('@/lib/cloudflare-oauth', () => ({
  revokeCloudflareOAuthToken: revokeCloudflare,
}));

import {
  revokeCloudflareToken,
  revokeGithubToken,
  revokeNetlifyToken,
  revokeVercelToken,
} from '@/lib/oauth-revoke';

const saved = {
  GITHUB_CLIENT_ID: process.env.GITHUB_CLIENT_ID,
  GITHUB_CLIENT_SECRET: process.env.GITHUB_CLIENT_SECRET,
};

beforeEach(() => {
  revokeCloudflare.mockReset();
  process.env.GITHUB_CLIENT_ID = 'gh-client';
  process.env.GITHUB_CLIENT_SECRET = 'gh-secret';
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  if (saved.GITHUB_CLIENT_ID === undefined) delete process.env.GITHUB_CLIENT_ID;
  else process.env.GITHUB_CLIENT_ID = saved.GITHUB_CLIENT_ID;
  if (saved.GITHUB_CLIENT_SECRET === undefined) delete process.env.GITHUB_CLIENT_SECRET;
  else process.env.GITHUB_CLIENT_SECRET = saved.GITHUB_CLIENT_SECRET;
});

describe('revokeGithubToken', () => {
  test('does not call GitHub when the OAuth app is not configured', async () => {
    delete process.env.GITHUB_CLIENT_ID;
    const fetchMock = vi.spyOn(globalThis, 'fetch');
    await expect(revokeGithubToken('gho_token')).resolves.toEqual({
      provider: 'github',
      revoked: false,
      reason: 'oauth_app_not_configured',
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  test.each([204, 404])('treats HTTP %s as revoked and sends the app credentials', async (status) => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null, { status }));
    await expect(revokeGithubToken('gho_token')).resolves.toEqual({ provider: 'github', revoked: true });
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(String(url)).toBe('https://api.github.com/applications/gh-client/grant');
    expect(init).toMatchObject({ method: 'DELETE' });
    const headers = init?.headers as Record<string, string>;
    expect(headers.Authorization).toBe(`Basic ${Buffer.from('gh-client:gh-secret').toString('base64')}`);
    expect(init?.body).toBe(JSON.stringify({ access_token: 'gho_token' }));
  });

  test('reports a provider refusal without throwing', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('no', { status: 403 }));
    await expect(revokeGithubToken('gho_token')).resolves.toEqual({ provider: 'github', revoked: false });
  });

  test('reports a network failure and an abort', async () => {
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('offline'));
    await expect(revokeGithubToken('gho_token')).resolves.toEqual({
      provider: 'github',
      revoked: false,
      reason: 'request_failed',
    });

    vi.useFakeTimers();
    vi.spyOn(globalThis, 'fetch').mockImplementation((_url, init) => new Promise((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })));
    }));
    const pending = revokeGithubToken('gho_token');
    await vi.advanceTimersByTimeAsync(5_000);
    await expect(pending).resolves.toEqual({ provider: 'github', revoked: false, reason: 'request_failed' });
  });
});

describe('revokeNetlifyToken', () => {
  test('accepts success and an already-revoked token', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null, { status: 200 }));
    await expect(revokeNetlifyToken('nf-token')).resolves.toEqual({ provider: 'netlify', revoked: true });
    expect(vi.mocked(fetch).mock.calls[0]?.[1]).toMatchObject({ method: 'POST' });
    expect(String(vi.mocked(fetch).mock.calls[0]?.[1]?.body)).toContain('token=nf-token');

    vi.mocked(fetch).mockResolvedValue(new Response(null, { status: 404 }));
    await expect(revokeNetlifyToken('nf-token')).resolves.toMatchObject({ revoked: true });
  });

  test('survives a provider error', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null, { status: 500 }));
    await expect(revokeNetlifyToken('nf-token')).resolves.toEqual({ provider: 'netlify', revoked: false });
    vi.mocked(fetch).mockRejectedValue(new Error('offline'));
    await expect(revokeNetlifyToken('nf-token')).resolves.toMatchObject({ reason: 'request_failed' });
  });
});

describe('other providers', () => {
  test('Vercel has no revocation endpoint', async () => {
    await expect(revokeVercelToken('vercel-token')).resolves.toEqual({
      provider: 'vercel',
      revoked: false,
      reason: 'no_revocation_endpoint',
    });
  });

  test('Cloudflare revocation is best-effort', async () => {
    revokeCloudflare.mockResolvedValue(true);
    await expect(revokeCloudflareToken('cf-token')).resolves.toEqual({ provider: 'cloudflare', revoked: true });
    revokeCloudflare.mockRejectedValue(new Error('down'));
    await expect(revokeCloudflareToken('cf-token')).resolves.toEqual({
      provider: 'cloudflare',
      revoked: false,
      reason: 'request_failed',
    });
  });
});
