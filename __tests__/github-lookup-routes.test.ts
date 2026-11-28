import { beforeEach, describe, expect, test, vi } from 'vitest';

vi.mock('server-only', () => ({}));
vi.mock('@/stack/server', () => ({ stackServerApp: { getUser: vi.fn(async () => ({ id: 'user-1' })) } }));
vi.mock('@/lib/integrations', () => ({
  getIntegrationTokens: vi.fn(async () => ({ githubAccessToken: 'gho_token' })),
}));

beforeEach(() => {
  vi.clearAllMocks();
  vi.restoreAllMocks();
});

describe('GitHub lookup routes', () => {
  test('org lookup does not return the upstream body', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ message: 'nope', token: 'gho_secretvalue' }), { status: 401, headers: { 'content-type': 'application/json' } })
    );
    const { GET } = await import('@/app/api/integrations/github/orgs/route');
    const response = await GET();
    expect(response.status).toBe(502);
    expect(await response.text()).not.toContain('gho_secretvalue');
  });

  test('check-repo rejects an owner that would change the GitHub path', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch');
    const { GET } = await import('@/app/api/integrations/github/check-repo/route');
    const response = await GET(new Request('https://factory.example/api/integrations/github/check-repo?name=app&owner=../../evil'));
    expect(response.status).toBe(400);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  test('check-repo reports availability without the upstream body', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ message: 'missing', token: 'gho_secretvalue' }), { status: 404, headers: { 'content-type': 'application/json' } })
    );
    const { GET } = await import('@/app/api/integrations/github/check-repo/route');
    const response = await GET(new Request('https://factory.example/api/integrations/github/check-repo?name=app&owner=ada'));
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body).toEqual({ available: true, owner: 'ada' });
    expect(JSON.stringify(body)).not.toContain('gho_secretvalue');
  });
});
