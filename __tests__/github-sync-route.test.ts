import { beforeEach, describe, expect, test, vi } from 'vitest';

vi.mock('server-only', () => ({}));
vi.mock('@/stack/server', () => ({ stackServerApp: { getUser: vi.fn() } }));
vi.mock('@/lib/integrations', () => ({ getIntegrationTokens: vi.fn() }));
vi.mock('@/lib/projects', () => ({
  getProject: vi.fn(),
  getFiles: vi.fn(async () => [{ path: 'index.html', content: 'old' }]),
  saveFiles: vi.fn(async () => ({ filesVersion: 2 })),
  createProjectVersion: vi.fn(async () => undefined),
}));
vi.mock('@/lib/github', () => ({ githubRequest: vi.fn() }));
vi.mock('@/lib/rate-limit', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/rate-limit')>();
  return { ...actual, consumeRateLimit: vi.fn() };
});

const { stackServerApp } = await import('@/stack/server');
const { getProject, saveFiles, createProjectVersion } = await import('@/lib/projects');

/** The sync handlers' `error in ctx` branch is typed as possibly missing. */
async function responseOf(pending: Promise<Response | undefined>): Promise<Response> {
  const response = await pending;
  if (!response) throw new Error('expected a response');
  return response;
}
const { getIntegrationTokens } = await import('@/lib/integrations');
const { githubRequest } = await import('@/lib/github');
const { consumeRateLimit } = await import('@/lib/rate-limit');

const project = {
  name: 'demo',
  prompt: 'p',
  status: 'completed',
  createdAt: 1,
  accessRole: 'editor' as const,
  repoUrl: 'https://github.com/acme/app',
};

function tree(entries: Array<Record<string, unknown>>, truncated = false) {
  (githubRequest as ReturnType<typeof vi.fn>).mockImplementation(async (url: string) => {
    if (url.endsWith('/acme/app')) return { default_branch: 'main' };
    if (url.includes('/git/trees/')) return { truncated, tree: entries };
    return { encoding: 'base64', content: Buffer.from('<h1>new</h1>').toString('base64') };
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  (stackServerApp.getUser as ReturnType<typeof vi.fn>).mockResolvedValue({ id: 'user-1' });
  (getProject as ReturnType<typeof vi.fn>).mockResolvedValue(project);
  (getIntegrationTokens as ReturnType<typeof vi.fn>).mockResolvedValue({ githubAccessToken: 'gho_token' });
  (consumeRateLimit as ReturnType<typeof vi.fn>).mockResolvedValue({ allowed: true, remaining: 2, resetAt: Date.now() + 60_000 });
  tree([{ path: 'index.html', type: 'blob', size: 12, url: 'https://api.github.com/blob/1' }]);
});

describe('GitHub sync route', () => {
  test('rejects anonymous, invalid, under-privileged, limited, and unlinked requests', async () => {
    const route = await import('@/app/api/integrations/github/sync/route');
    (stackServerApp.getUser as ReturnType<typeof vi.fn>).mockResolvedValueOnce(null);
    expect((await responseOf(route.GET(new Request('https://factory.example/api/integrations/github/sync?projectName=demo')))).status).toBe(401);

    expect((await responseOf(route.POST(new Request('https://factory.example/sync', { method: 'POST', body: '{}' })))).status).toBe(400);

    (getProject as ReturnType<typeof vi.fn>).mockResolvedValueOnce({ ...project, accessRole: 'viewer' });
    expect((await responseOf(route.GET(new Request('https://factory.example/sync?projectName=demo')))).status).toBe(403);
    expect(consumeRateLimit).not.toHaveBeenCalled();

    (consumeRateLimit as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      allowed: false, remaining: 0, resetAt: Date.now() + 4_000, bucket: 'github-sync',
    });
    expect((await responseOf(route.GET(new Request('https://factory.example/sync?projectName=demo')))).status).toBe(429);

    (getProject as ReturnType<typeof vi.fn>).mockResolvedValueOnce({ ...project, repoUrl: undefined });
    expect((await responseOf(route.GET(new Request('https://factory.example/sync?projectName=demo')))).status).toBe(400);

    (getIntegrationTokens as ReturnType<typeof vi.fn>).mockResolvedValueOnce(null);
    expect((await responseOf(route.GET(new Request('https://factory.example/sync?projectName=demo')))).status).toBe(400);
    expect(githubRequest).not.toHaveBeenCalled();
  });

  test('refuses an unsafe or oversized tree and a non-text blob', async () => {
    const route = await import('@/app/api/integrations/github/sync/route');
    const get = () => responseOf(route.GET(new Request('https://factory.example/sync?projectName=demo')));

    tree([{ path: '../secret.html', type: 'blob', size: 4, url: 'https://api.github.com/blob/1' }]);
    expect(await (await get()).json()).toMatchObject({ error: 'Repository has no supported app files to sync' });

    tree([], true);
    expect(await (await get()).json()).toMatchObject({ error: 'Repository tree is too large to sync safely' });

    tree(Array.from({ length: 201 }, (_, index) => ({
      path: `page-${index}.html`, type: 'blob', size: 1, url: `https://api.github.com/blob/${index}`,
    })));
    expect(await (await get()).json()).toMatchObject({ error: 'GitHub sync is limited to 200 supported files' });

    tree([{ path: 'index.html', type: 'blob', size: 500_001, url: 'https://api.github.com/blob/1' }]);
    expect(await (await get()).json()).toMatchObject({ error: 'GitHub sync is limited to 2 MB and 500 KB per file' });

    (githubRequest as ReturnType<typeof vi.fn>).mockImplementation(async (url: string) => {
      if (url.endsWith('/acme/app')) return { default_branch: 'main' };
      if (url.includes('/git/trees/')) return { tree: [{ path: 'index.html', type: 'blob', size: 4, url: 'https://api.github.com/blob/1' }] };
      return { encoding: 'utf-8', content: 'nope' };
    });
    expect(await (await get()).json()).toMatchObject({ error: 'Unable to decode index.html' });

    (githubRequest as ReturnType<typeof vi.fn>).mockImplementation(async (url: string) => {
      if (url.endsWith('/acme/app')) return { default_branch: 'main' };
      if (url.includes('/git/trees/')) return { tree: [{ path: 'index.html', type: 'blob', size: 4, url: 'https://api.github.com/blob/1' }] };
      return { encoding: 'base64', content: Buffer.from('a\0b').toString('base64') };
    });
    expect(await (await get()).json()).toMatchObject({ error: 'index.html is not valid UTF-8 text' });
  });

  test('previews a diff and pulls files only after saving a version', async () => {
    const route = await import('@/app/api/integrations/github/sync/route');
    const preview = await responseOf(route.GET(new Request('https://factory.example/sync?projectName=demo')));
    expect(await preview.json()).toMatchObject({
      repository: 'acme/app',
      branch: 'main',
      fileCount: 1,
      diff: { changed: ['index.html'], added: [], removed: [] },
    });
    expect(saveFiles).not.toHaveBeenCalled();

    const pulled = await responseOf(route.POST(new Request('https://factory.example/sync', {
      method: 'POST',
      body: JSON.stringify({ projectName: 'demo' }),
    })));
    expect(pulled.status).toBe(200);
    expect(createProjectVersion).toHaveBeenCalledWith('demo', 'Before pulling acme/app@main', [{ path: 'index.html', content: 'old' }]);
    expect(saveFiles).toHaveBeenCalledWith('demo', [expect.objectContaining({
      path: 'index.html',
      content: '<h1>new</h1>',
      fileType: 'page',
    })]);
    const versionOrder = (createProjectVersion as ReturnType<typeof vi.fn>).mock.invocationCallOrder[0] ?? 0;
    const saveOrder = (saveFiles as ReturnType<typeof vi.fn>).mock.invocationCallOrder[0] ?? 0;
    expect(versionOrder).toBeLessThan(saveOrder);
  });
});
