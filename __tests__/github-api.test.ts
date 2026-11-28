import { afterEach, describe, expect, test, vi } from 'vitest';
import { commitGitHubTree, createGitHubRepo, findGitHubRepo, GitHubApiError, githubRequest } from '@/lib/github';

afterEach(() => {
  vi.restoreAllMocks();
});

const repo = {
  id: 7,
  name: 'app',
  full_name: 'acme/app',
  default_branch: 'main',
  owner: { login: 'acme' },
};

describe('githubRequest', () => {
  test('surfaces GitHub\'s message and drops the rest of the body', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json(
      { message: 'Bad credentials', documentation_url: 'https://secret.example/echo' },
      { status: 401 }
    ));
    await expect(githubRequest('/user', 'token')).rejects.toMatchObject({
      name: 'GitHubApiError',
      status: 401,
    });
    try {
      await githubRequest('/user', 'token');
    } catch (error) {
      expect(error).toBeInstanceOf(GitHubApiError);
      expect((error as Error).message).toContain('Bad credentials');
      expect((error as Error).message).not.toContain('secret.example');
    }
  });

  test('returns nothing for 204 and rejects a shape it was asked to trust', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response(null, { status: 204 }));
    await expect(githubRequest('/repos/acme/app', 'token')).resolves.toBeUndefined();
    expect(fetchMock.mock.calls[0]?.[1]).toMatchObject({
      headers: expect.objectContaining({ Authorization: 'Bearer token' }),
    });

    fetchMock.mockImplementation(async () => Response.json({ unexpected: true }, { status: 200 }));
    await expect(githubRequest('/user/repos', 'token', undefined, undefined as never)).resolves.toMatchObject({ unexpected: true });
    const { z } = await import('zod');
    await expect(githubRequest('/repos/acme/app', 'token', undefined, z.object({ id: z.number() }))).rejects.toMatchObject({
      status: 502,
    });
  });
});

describe('findGitHubRepo and createGitHubRepo', () => {
  test('treats 404 as missing and rethrows other failures', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({ message: 'Not Found' }, { status: 404 }));
    await expect(findGitHubRepo('acme/missing', 'token')).resolves.toBeNull();
    vi.mocked(fetch).mockResolvedValue(Response.json({ message: 'down' }, { status: 503 }));
    await expect(findGitHubRepo('acme/app', 'token')).rejects.toBeInstanceOf(GitHubApiError);
  });

  test('creates under the user or an org', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json(repo));
    await createGitHubRepo({ token: 'token', org: null, name: 'app', isPrivate: true, description: 'hello' });
    expect(String(fetchMock.mock.calls[0]?.[0])).toBe('https://api.github.com/user/repos');
    expect(JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body))).toMatchObject({
      name: 'app',
      private: true,
      auto_init: true,
    });

    await createGitHubRepo({ token: 'token', org: 'acme org', name: 'app', isPrivate: false });
    expect(String(fetchMock.mock.calls[1]?.[0])).toBe('https://api.github.com/orgs/acme%20org/repos');
  });
});

describe('commitGitHubTree', () => {
  test('does not commit when the tree is unchanged', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(Response.json({ object: { sha: 'parent' } }))
      .mockResolvedValueOnce(Response.json({ tree: { sha: 'tree-1' } }))
      .mockResolvedValueOnce(Response.json({ sha: 'tree-1' }));

    await expect(commitGitHubTree({
      token: 'token',
      repo: 'acme/app',
      branch: 'release/1',
      files: [{ path: 'index.html', content: '<h1>Hi</h1>' }],
      message: 'sync',
    })).resolves.toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(String(fetchMock.mock.calls[0]?.[0])).toContain('/git/ref/heads/release%2F1');
  });

  test('replaces the branch with one commit when files changed', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(Response.json({ object: { sha: 'parent' } }))
      .mockResolvedValueOnce(Response.json({ tree: { sha: 'tree-old' } }))
      .mockResolvedValueOnce(Response.json({ sha: 'tree-new' }))
      .mockResolvedValueOnce(Response.json({ sha: 'commit-1' }))
      .mockResolvedValueOnce(new Response(null, { status: 204 }));

    await expect(commitGitHubTree({
      token: 'token',
      repo: 'acme/app',
      branch: 'main',
      files: [{ path: 'index.html', content: '<h1>Hi</h1>' }],
      message: 'sync',
    })).resolves.toEqual({ sha: 'commit-1' });

    const treeBody = JSON.parse(String(fetchMock.mock.calls[2]?.[1]?.body));
    expect(treeBody.tree).toEqual([
      { path: 'index.html', mode: '100644', type: 'blob', content: '<h1>Hi</h1>' },
    ]);
    expect(treeBody.base_tree).toBeUndefined();
    expect(JSON.parse(String(fetchMock.mock.calls[4]?.[1]?.body))).toEqual({ sha: 'commit-1' });
    expect(fetchMock.mock.calls[4]?.[1]).toMatchObject({ method: 'PATCH' });
  });
});
