import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

vi.mock('server-only', () => ({}));
vi.mock('@/stack/server', () => ({ stackServerApp: { getUser: vi.fn(async () => ({ id: 'user-1' })) } }));
vi.mock('@/lib/oauth', () => ({
  consumeOAuthStateCookie: vi.fn(async () => '/settings'),
  getBaseUrl: vi.fn(async () => 'https://factory.example'),
}));
vi.mock('@/lib/integrations', () => ({ upsertIntegrationTokens: vi.fn() }));

afterEach(() => {
  vi.restoreAllMocks();
});

beforeEach(() => {
  vi.clearAllMocks();
  process.env.GITHUB_CLIENT_ID = 'github-client';
  process.env.GITHUB_CLIENT_SECRET = 'github-client-secret-value';
  process.env.NETLIFY_CLIENT_ID = 'netlify-client';
  process.env.NETLIFY_CLIENT_SECRET = 'netlify-client-secret-value';
});

describe('OAuth token exchange logs', () => {
  test('GitHub failure logs the status and not the response body', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('client_secret=github-client-secret-value', { status: 400 }));
    const { GET } = await import('@/app/api/integrations/github/callback/route');
    const response = await GET(new Request('https://factory.example/api/integrations/github/callback?code=abc&state=state-1'));
    expect(response.status).toBe(502);
    expect(JSON.stringify(errorSpy.mock.calls)).not.toContain('github-client-secret-value');
    expect(fetch).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ signal: expect.any(AbortSignal) }));
    errorSpy.mockRestore();
  });

  test('Netlify failure logs the status and not the response body', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('client_secret=netlify-client-secret-value', { status: 400 }));
    const { GET } = await import('@/app/api/integrations/netlify/callback/route');
    const response = await GET(new Request('https://factory.example/api/integrations/netlify/callback?code=abc&state=state-1'));
    expect(response.status).toBe(502);
    expect(JSON.stringify(errorSpy.mock.calls)).not.toContain('netlify-client-secret-value');
    errorSpy.mockRestore();
  });
});
