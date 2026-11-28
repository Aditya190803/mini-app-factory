import { afterEach, describe, expect, test, vi } from 'vitest';
import { ensureNetlifySiteForRepo, NetlifyApiError, netlifyRequest } from '@/lib/netlify';

afterEach(() => {
  vi.restoreAllMocks();
});

const repo = { id: 9, name: 'app', owner: 'acme', branch: 'main', isPrivate: true };

function json(body: unknown, status = 200) {
  return Response.json(body, { status });
}

describe('netlifyRequest', () => {
  test('sends the bearer token and raises a typed error without dumping the raw body', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(json({ name: 'site' }));
    await expect(netlifyRequest('/sites/app', 'nf-token')).resolves.toEqual({ name: 'site' });
    expect(fetchMock.mock.calls[0]?.[1]).toMatchObject({
      headers: expect.objectContaining({ Authorization: 'Bearer nf-token' }),
    });

    fetchMock.mockImplementation(async () => json({ message: 'nope', errors: { token: 'nf-token' } }, 422));
    await expect(netlifyRequest('/sites', 'nf-token')).rejects.toMatchObject({ status: 422 });
    try {
      await netlifyRequest('/sites', 'nf-token');
    } catch (error) {
      expect(error).toBeInstanceOf(NetlifyApiError);
      expect((error as Error).message).toContain('nope');
      expect((error as Error).message).not.toContain('nf-token');
    }
  });
});

describe('ensureNetlifySiteForRepo', () => {
  test('reuses a site already linked to the repo even if the rebuild call fails', async () => {
    vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(json({
        id: 'site-1',
        name: 'app',
        ssl_url: 'https://app.netlify.app',
        build_settings: { repo_url: 'https://github.com/acme/app' },
      }))
      .mockResolvedValueOnce(json({ message: 'build busy' }, 500));

    await expect(ensureNetlifySiteForRepo({
      netlifyToken: 'nf',
      githubToken: 'gh',
      existingSiteName: 'app',
      preferredSiteName: 'app',
      repo,
    })).resolves.toEqual({ name: 'app', url: 'https://app.netlify.app', reused: true });
    expect(vi.mocked(fetch)).toHaveBeenCalledTimes(2);
  });

  test('creates a site when none is linked, and retries a taken name', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(json({ message: 'missing' }, 404))
      .mockResolvedValueOnce(json({ id: 'key-1', public_key: 'ssh-ed25519 AAA' }))
      .mockResolvedValueOnce(json({}))
      .mockResolvedValueOnce(json([]))
      .mockResolvedValueOnce(json({}))
      .mockResolvedValueOnce(json({ message: 'name taken' }, 422))
      .mockResolvedValueOnce(json({ id: 'site-2', name: 'app-abcd', ssl_url: 'https://app-abcd.netlify.app' }));

    const created = await ensureNetlifySiteForRepo({
      netlifyToken: 'nf',
      githubToken: 'gh',
      existingSiteName: 'old',
      preferredSiteName: 'app',
      repo,
    });
    expect(created).toMatchObject({ name: 'app-abcd', reused: false });
    const urls = fetchMock.mock.calls.map((call) => String(call[0]));
    expect(urls[0]).toContain('/sites/old.netlify.app');
    expect(urls.some((url) => url.includes('/repos/acme/app/keys'))).toBe(true);
    expect(urls.some((url) => url.includes('/repos/acme/app/hooks'))).toBe(true);
    const siteCalls = fetchMock.mock.calls.filter((call) => String(call[0]).endsWith('/sites') && call[1]?.method === 'POST');
    expect(siteCalls).toHaveLength(2);
    expect(JSON.parse(String(siteCalls[0]?.[1]?.body)).name).toBe('app');
    expect(JSON.parse(String(siteCalls[1]?.[1]?.body)).name).toMatch(/^app-/);
  });

  test('does not add a second Netlify hook and propagates unexpected errors', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(json({ id: 'key-1', public_key: 'ssh-ed25519 AAA' }))
      .mockResolvedValueOnce(json({}))
      .mockResolvedValueOnce(json([{ config: { url: 'https://api.netlify.com/hooks/github' } }]))
      .mockResolvedValueOnce(json({ name: 'app', url: 'https://app.netlify.app' }));

    await expect(ensureNetlifySiteForRepo({
      netlifyToken: 'nf',
      githubToken: 'gh',
      preferredSiteName: 'app',
      repo,
    })).resolves.toMatchObject({ reused: false, name: 'app' });
    expect(fetchMock.mock.calls.filter((call) => String(call[0]).includes('/hooks') && call[1]?.method === 'POST')).toHaveLength(0);

    vi.mocked(fetch).mockReset();
    vi.mocked(fetch).mockResolvedValue(json({ message: 'down' }, 503));
    await expect(ensureNetlifySiteForRepo({
      netlifyToken: 'nf',
      githubToken: 'gh',
      preferredSiteName: 'app',
      repo,
    })).rejects.toBeInstanceOf(NetlifyApiError);
  });
});
