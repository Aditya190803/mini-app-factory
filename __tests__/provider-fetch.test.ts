import { afterEach, describe, expect, test, vi } from 'vitest';
import { providerSignal } from '@/lib/fetch-timeout';
import { cloudflareRequest } from '@/lib/cloudflare';
import { GitHubApiError, githubRequest } from '@/lib/github';
import { netlifyRequest } from '@/lib/netlify';

afterEach(() => {
  vi.restoreAllMocks();
});

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

describe('provider fetch timeouts', () => {
  test('aborts when the budget runs out', async () => {
    const signal = providerSignal(undefined, 20);
    await new Promise((resolve) => signal.addEventListener('abort', resolve));
    expect(signal.aborted).toBe(true);
  });

  test('cloudflare, github, and netlify calls carry an abort signal', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => jsonResponse({ success: true, result: [], login: 'ada', id: 1 }));
    await cloudflareRequest('/accounts', 'token');
    await githubRequest('/user', 'token');
    await netlifyRequest('/user', 'token');
    for (const call of fetchMock.mock.calls) {
      expect(call[1]?.signal).toBeInstanceOf(AbortSignal);
    }
  });

  test('refuses to send a GitHub token to an absolute URL', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch');
    await expect(githubRequest('https://evil.example/steal', 'gho_secret')).rejects.toBeInstanceOf(GitHubApiError);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
