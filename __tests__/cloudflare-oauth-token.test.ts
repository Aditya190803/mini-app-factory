import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import {
  createCloudflareAuthorizationUrl,
  DEFAULT_CLOUDFLARE_OAUTH_SCOPES,
  exchangeCloudflareCode,
  refreshCloudflareAccessToken,
  revokeCloudflareOAuthToken,
} from '@/lib/cloudflare-oauth';

beforeEach(() => {
  process.env.CLOUDFLARE_CLIENT_ID = 'cf-client';
  process.env.CLOUDFLARE_CLIENT_SECRET = 'cf-secret';
  delete process.env.CLOUDFLARE_OAUTH_SCOPES;
});

afterEach(() => {
  vi.restoreAllMocks();
  delete process.env.CLOUDFLARE_CLIENT_ID;
  delete process.env.CLOUDFLARE_CLIENT_SECRET;
  delete process.env.CLOUDFLARE_OAUTH_SCOPES;
});

describe('Cloudflare OAuth token exchange', () => {
  test('refuses to start when the app is not configured', () => {
    delete process.env.CLOUDFLARE_CLIENT_ID;
    expect(() => createCloudflareAuthorizationUrl({
      state: 's',
      redirectUri: 'https://factory.example/cb',
      codeChallenge: 'challenge',
    })).toThrow(/not configured/);
  });

  test('builds a PKCE authorization URL and honors a scope override', () => {
    const url = createCloudflareAuthorizationUrl({
      state: 'state-1',
      redirectUri: 'https://factory.example/api/integrations/cloudflare/callback',
      codeChallenge: 'challenge-1',
    });
    expect(url.origin).toBe('https://dash.cloudflare.com');
    expect(url.searchParams.get('code_challenge_method')).toBe('S256');
    expect(url.searchParams.get('code_challenge')).toBe('challenge-1');
    expect(url.searchParams.get('scope')).toBe(DEFAULT_CLOUDFLARE_OAUTH_SCOPES);
    expect(url.searchParams.get('redirect_uri')).toBe('https://factory.example/api/integrations/cloudflare/callback');

    process.env.CLOUDFLARE_OAUTH_SCOPES = 'account:read offline_access';
    const narrowed = createCloudflareAuthorizationUrl({
      state: 'state-1',
      redirectUri: 'https://factory.example/cb',
      codeChallenge: 'challenge-1',
    });
    expect(narrowed.searchParams.get('scope')).toBe('account:read offline_access');
  });

  test('exchanges a code with the verifier and refreshes with the refresh token', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({
      access_token: 'access-1',
      refresh_token: 'refresh-1',
      expires_in: 120,
      scope: 'workers:write',
    }));

    const exchanged = await exchangeCloudflareCode({
      code: 'code-1',
      redirectUri: 'https://factory.example/cb',
      codeVerifier: 'verifier-1',
    });
    expect(exchanged.accessToken).toBe('access-1');
    expect(exchanged.refreshToken).toBe('refresh-1');
    expect(exchanged.expiresAt).toBeGreaterThan(Date.now());
    const body = String(fetchMock.mock.calls[0]?.[1]?.body);
    expect(body).toContain('grant_type=authorization_code');
    expect(body).toContain('code_verifier=verifier-1');
    const headers = fetchMock.mock.calls[0]?.[1]?.headers as Record<string, string>;
    expect(headers.Authorization).toBe(`Basic ${Buffer.from('cf-client:cf-secret').toString('base64')}`);

    fetchMock.mockResolvedValue(Response.json({ access_token: 'access-2', expires_in: 60 }));
    const refreshed = await refreshCloudflareAccessToken('refresh-1');
    expect(refreshed.accessToken).toBe('access-2');
    expect(String(fetchMock.mock.calls[1]?.[1]?.body)).toContain('grant_type=refresh_token');
  });

  test('hides upstream failures and still reports a token-less success', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json(
      { error: 'invalid_grant', error_description: 'client_secret=cf-secret' },
      { status: 400 }
    ));
    await expect(exchangeCloudflareCode({ code: 'bad', redirectUri: 'https://factory.example/cb' })).rejects.toThrow(
      'Cloudflare authorization failed'
    );

    vi.mocked(fetch).mockResolvedValue(Response.json({ error_description: 'no token issued' }, { status: 200 }));
    await expect(refreshCloudflareAccessToken('refresh-1')).rejects.toThrow('no token issued');
  });

  test('revokes a token only when Cloudflare accepts it', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null, { status: 200 }));
    await expect(revokeCloudflareOAuthToken('access-1')).resolves.toBe(true);
    expect(String(fetchMock.mock.calls[0]?.[0])).toBe('https://dash.cloudflare.com/oauth2/revoke');
    expect(String(fetchMock.mock.calls[0]?.[1]?.body)).toContain('token=access-1');

    fetchMock.mockResolvedValue(new Response(null, { status: 401 }));
    await expect(revokeCloudflareOAuthToken('access-1')).resolves.toBe(false);
  });
});
