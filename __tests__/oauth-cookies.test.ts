import { beforeEach, describe, expect, test, vi } from 'vitest';

const jar = vi.hoisted(() => {
  const values = new Map<string, { value: string; options?: Record<string, unknown> }>();
  const headerStore = new Map<string, string>();
  return { values, headerStore };
});

vi.mock('next/headers', () => ({
  cookies: vi.fn(async () => ({
    get: (name: string) => jar.values.get(name),
    set: (name: string, value: string, options?: Record<string, unknown>) => {
      jar.values.set(name, { value, options });
    },
    delete: (name: string) => {
      jar.values.delete(name);
    },
  })),
  headers: vi.fn(async () => ({
    get: (name: string) => jar.headerStore.get(name) ?? null,
  })),
}));

import { consumeOAuthState, createOAuthStateCookie, getBaseUrl } from '@/lib/oauth';

beforeEach(() => {
  jar.values.clear();
  jar.headerStore.clear();
  delete process.env.NEXT_PUBLIC_APP_URL;
});

describe('getBaseUrl', () => {
  test('uses the configured public origin and ignores a caller-supplied host', async () => {
    process.env.NEXT_PUBLIC_APP_URL = 'https://factory.example/';
    jar.headerStore.set('x-forwarded-host', 'evil.example');
    jar.headerStore.set('host', 'evil.example');
    await expect(getBaseUrl()).resolves.toBe('https://factory.example');
  });

  test('falls back to Host and only treats x-forwarded-proto as the scheme', async () => {
    jar.headerStore.set('host', 'factory.internal');
    jar.headerStore.set('x-forwarded-host', 'evil.example');
    jar.headerStore.set('x-forwarded-proto', 'https');
    await expect(getBaseUrl()).resolves.toBe('https://factory.internal');

    jar.headerStore.set('x-forwarded-proto', 'http');
    await expect(getBaseUrl()).resolves.toBe('http://factory.internal');
  });
});

describe('OAuth state cookie', () => {
  test('stores an httpOnly state and returns it', async () => {
    const state = await createOAuthStateCookie('oauth_github_state', '/settings', 'verifier-1');
    const stored = jar.values.get('oauth_github_state');
    expect(JSON.parse(stored?.value ?? '')).toEqual({
      state,
      returnTo: '/settings',
      codeVerifier: 'verifier-1',
    });
    expect(stored?.options).toMatchObject({ httpOnly: true, sameSite: 'lax', path: '/', secure: false });
  });

  test('marks the cookie secure in production', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    try {
      await createOAuthStateCookie('oauth_github_state', '/');
      expect(jar.values.get('oauth_github_state')?.options).toMatchObject({ secure: true });
    } finally {
      vi.unstubAllEnvs();
    }
  });

  test('consumes a matching state once and sanitizes the stored return path', async () => {
    const state = await createOAuthStateCookie('oauth_github_state', 'https://evil.example/phish');
    await expect(consumeOAuthState('oauth_github_state', state)).resolves.toEqual({
      returnTo: '/',
      codeVerifier: undefined,
    });
    expect(jar.values.has('oauth_github_state')).toBe(false);
    await expect(consumeOAuthState('oauth_github_state', state)).resolves.toBeNull();
  });

  test('deletes the cookie when the state does not match or the payload is junk', async () => {
    await createOAuthStateCookie('oauth_github_state', '/settings', 'verifier-1');
    await expect(consumeOAuthState('oauth_github_state', 'wrong')).resolves.toBeNull();
    expect(jar.values.has('oauth_github_state')).toBe(false);

    jar.values.set('oauth_github_state', { value: '{not-json' });
    await expect(consumeOAuthState('oauth_github_state', 'anything')).resolves.toBeNull();
    expect(jar.values.has('oauth_github_state')).toBe(false);
  });

  test('keeps a same-origin return path and its verifier', async () => {
    const state = await createOAuthStateCookie('oauth_netlify_state', '/edit/demo?tab=1#x', 'verifier-1');
    await expect(consumeOAuthState('oauth_netlify_state', state)).resolves.toEqual({
      returnTo: '/edit/demo?tab=1#x',
      codeVerifier: 'verifier-1',
    });
  });
});
