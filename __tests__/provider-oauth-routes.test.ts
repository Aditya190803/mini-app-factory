import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

vi.mock('server-only', () => ({}));
vi.mock('@/stack/server', () => ({ stackServerApp: { getUser: vi.fn() } }));
vi.mock('@/lib/oauth', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/oauth')>();
  return {
    ...actual,
    createOAuthStateCookie: vi.fn(async () => 'state-1'),
    consumeOAuthStateCookie: vi.fn(),
    getBaseUrl: vi.fn(async () => 'https://factory.example'),
  };
});
vi.mock('@/lib/integrations', () => ({ upsertIntegrationTokens: vi.fn() }));

const { stackServerApp } = await import('@/stack/server');
const oauth = await import('@/lib/oauth');
const { upsertIntegrationTokens } = await import('@/lib/integrations');

const saved: Record<string, string | undefined> = {};

beforeEach(() => {
  vi.clearAllMocks();
  (stackServerApp.getUser as ReturnType<typeof vi.fn>).mockResolvedValue({ id: 'user-1' });
  (oauth.getBaseUrl as ReturnType<typeof vi.fn>).mockResolvedValue('https://factory.example');
  (oauth.createOAuthStateCookie as ReturnType<typeof vi.fn>).mockResolvedValue('state-1');
});

afterEach(() => {
  vi.restoreAllMocks();
  for (const key of ['GITHUB_CLIENT_ID', 'GITHUB_CLIENT_SECRET', 'NETLIFY_CLIENT_ID', 'NETLIFY_CLIENT_SECRET']) {
    if (saved[key] === undefined) delete process.env[key];
    else process.env[key] = saved[key];
  }
});

function remember(key: string, value: string | undefined) {
  if (!(key in saved)) saved[key] = process.env[key];
  if (value === undefined) delete process.env[key];
  else process.env[key] = value;
}

describe('GitHub and Netlify OAuth start', () => {
  test('refuses anonymous users and a missing client id', async () => {
    const github = await import('@/app/api/integrations/github/start/route');
    const netlify = await import('@/app/api/integrations/netlify/start/route');
    (stackServerApp.getUser as ReturnType<typeof vi.fn>).mockResolvedValue(null);
    expect((await github.GET(new Request('https://evil.example/start'))).status).toBe(401);
    expect((await netlify.GET(new Request('https://evil.example/start'))).status).toBe(401);

    (stackServerApp.getUser as ReturnType<typeof vi.fn>).mockResolvedValue({ id: 'user-1' });
    remember('GITHUB_CLIENT_ID', undefined);
    remember('NETLIFY_CLIENT_ID', undefined);
    expect((await github.GET(new Request('https://factory.example/start'))).status).toBe(500);
    expect((await netlify.GET(new Request('https://factory.example/start'))).status).toBe(500);
    expect(oauth.createOAuthStateCookie).toHaveBeenCalled();
  });

  test('stores a same-origin return path and redirects on the configured host', async () => {
    remember('GITHUB_CLIENT_ID', 'gh-client');
    remember('NETLIFY_CLIENT_ID', 'nf-client');
    const github = await import('@/app/api/integrations/github/start/route');
    const netlify = await import('@/app/api/integrations/netlify/start/route');

    const githubResponse = await github.GET(new Request('https://evil.example/api/integrations/github/start?returnTo=https://evil.example/phish'));
    const githubLocation = new URL(githubResponse.headers.get('location') || '');
    expect(githubLocation.origin).toBe('https://github.com');
    expect(githubLocation.searchParams.get('redirect_uri')).toBe('https://factory.example/api/integrations/github/callback');
    expect(githubLocation.searchParams.get('scope')).toBe('repo');
    expect(oauth.createOAuthStateCookie).toHaveBeenCalledWith('oauth_github_state', '/');

    const netlifyResponse = await netlify.GET(new Request('https://evil.example/api/integrations/netlify/start?returnTo=//evil.example'));
    const netlifyLocation = new URL(netlifyResponse.headers.get('location') || '');
    expect(netlifyLocation.origin).toBe('https://app.netlify.com');
    expect(netlifyLocation.searchParams.get('redirect_uri')).toBe('https://factory.example/api/integrations/netlify/callback');
    expect(oauth.createOAuthStateCookie).toHaveBeenCalledWith('oauth_netlify_state', '/');
  });
});

describe('GitHub and Netlify OAuth callback', () => {
  test('rejects a missing code and an invalid state before calling the provider', async () => {
    const github = await import('@/app/api/integrations/github/callback/route');
    const fetchMock = vi.spyOn(globalThis, 'fetch');
    expect((await github.GET(new Request('https://factory.example/callback?state=state-1'))).status).toBe(400);
    (oauth.consumeOAuthStateCookie as ReturnType<typeof vi.fn>).mockResolvedValue(null);
    const invalid = await github.GET(new Request('https://factory.example/callback?code=code-1&state=wrong'));
    expect(invalid.status).toBe(400);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  test('does not return the GitHub token body and stores only the access token', async () => {
    remember('GITHUB_CLIENT_ID', 'gh-client');
    remember('GITHUB_CLIENT_SECRET', 'gh-secret');
    (oauth.consumeOAuthStateCookie as ReturnType<typeof vi.fn>).mockResolvedValue('/settings?tab=1');
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json(
      { error: 'bad_verification_code', error_description: 'client_secret was leaked-secret' },
      { status: 200 },
    ));
    const github = await import('@/app/api/integrations/github/callback/route');
    const errored = await github.GET(new Request('https://factory.example/callback?code=code-1&state=state-1'));
    expect(errored.status).toBe(500);
    expect(await errored.text()).not.toContain('leaked-secret');
    expect(upsertIntegrationTokens).not.toHaveBeenCalled();

    fetchMock.mockImplementation(async () => new Response('upstream echoed client_secret', { status: 401 }));
    const failed = await github.GET(new Request('https://factory.example/callback?code=code-1&state=state-1'));
    expect(failed.status).toBe(502);
    expect(await failed.text()).not.toContain('client_secret');

    fetchMock.mockImplementation(async () => Response.json({ access_token: 'gho_token' }));
    const ok = await github.GET(new Request('https://evil.example/callback?code=code-1&state=state-1'));
    expect(ok.status).toBe(302);
    expect(ok.headers.get('location')).toBe('https://factory.example/settings?tab=1&connected=github');
    expect(upsertIntegrationTokens).toHaveBeenCalledWith({ githubAccessToken: 'gho_token' });
    const exchange = fetchMock.mock.calls.at(-1);
    expect(String(exchange?.[0])).toBe('https://github.com/login/oauth/access_token');
    expect(JSON.parse(String(exchange?.[1]?.body))).toMatchObject({
      client_id: 'gh-client',
      code: 'code-1',
      redirect_uri: 'https://factory.example/api/integrations/github/callback',
    });
  });

  test('exchanges a Netlify code as a form body and refuses a tokenless response', async () => {
    remember('NETLIFY_CLIENT_ID', 'nf-client');
    remember('NETLIFY_CLIENT_SECRET', 'nf-secret');
    (oauth.consumeOAuthStateCookie as ReturnType<typeof vi.fn>).mockResolvedValue('/settings');
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json({}));
    const netlify = await import('@/app/api/integrations/netlify/callback/route');
    expect((await netlify.GET(new Request('https://factory.example/callback?code=code-1&state=state-1'))).status).toBe(500);

    fetchMock.mockImplementation(async () => Response.json({ access_token: 'nf_token' }));
    const ok = await netlify.GET(new Request('https://factory.example/callback?code=code-1&state=state-1'));
    expect(ok.headers.get('location')).toBe('https://factory.example/settings?connected=netlify');
    const body = String(fetchMock.mock.calls.at(-1)?.[1]?.body);
    expect(body).toContain('grant_type=authorization_code');
    expect(body).toContain('code=code-1');
    expect(fetchMock.mock.calls.at(-1)?.[1]?.headers).toMatchObject({
      'Content-Type': 'application/x-www-form-urlencoded',
    });
    expect(upsertIntegrationTokens).toHaveBeenCalledWith({ netlifyAccessToken: 'nf_token' });
  });
});
