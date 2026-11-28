import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

vi.mock('server-only', () => ({}));
vi.mock('@/stack/server', () => ({ stackServerApp: { getUser: vi.fn() } }));
vi.mock('@/lib/rate-limit', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/rate-limit')>();
  return { ...actual, consumeRateLimit: vi.fn() };
});
vi.mock('@/lib/projects', () => ({
  projectExists: vi.fn(async () => false),
  reserveProjectName: vi.fn(async () => true),
}));
vi.mock('@/lib/project-runs', () => ({ cancelProjectRun: vi.fn(async () => undefined) }));
vi.mock('@/lib/error-reporting', () => ({ reportError: vi.fn() }));
vi.mock('@/lib/ai-settings-store', () => ({ listAIAdminAudit: vi.fn(async () => [{ action: 'save' }]) }));
vi.mock('@/lib/integrations', () => ({
  getIntegrationTokens: vi.fn(),
  getIntegrationStatus: vi.fn(async () => ({ githubConnected: true, cloudflareConnected: false })),
  upsertIntegrationTokens: vi.fn(),
}));
vi.mock('@/lib/cloudflare', () => ({ listCloudflareAccounts: vi.fn() }));
vi.mock('@/lib/cloudflare-oauth', () => ({ isCloudflareOAuthConfigured: vi.fn(() => false) }));

const { stackServerApp } = await import('@/stack/server');
const { consumeRateLimit } = await import('@/lib/rate-limit');
const { projectExists, reserveProjectName } = await import('@/lib/projects');
const { cancelProjectRun } = await import('@/lib/project-runs');
const { reportError } = await import('@/lib/error-reporting');
const { listAIAdminAudit } = await import('@/lib/ai-settings-store');
const { getIntegrationTokens, upsertIntegrationTokens } = await import('@/lib/integrations');
const { listCloudflareAccounts } = await import('@/lib/cloudflare');

const user = { id: 'user-1', primaryEmail: 'user@example.com', primaryEmailVerified: true };
const admin = { id: 'admin-1', primaryEmail: 'admin@example.com', primaryEmailVerified: true };
const env = {
  OPENCODE_API_KEY: process.env.OPENCODE_API_KEY,
  AI_GATEWAY_API_KEY: process.env.AI_GATEWAY_API_KEY,
  AI_GATEWAY_BASE_URL: process.env.AI_GATEWAY_BASE_URL,
  VERCEL_GIT_COMMIT_SHA: process.env.VERCEL_GIT_COMMIT_SHA,
  MAF_ADMIN_EMAILS: process.env.MAF_ADMIN_EMAILS,
};

function jsonRequest(url: string, body: unknown) {
  return new Request(url, { method: 'POST', body: JSON.stringify(body) });
}

beforeEach(() => {
  vi.clearAllMocks();
  (stackServerApp.getUser as ReturnType<typeof vi.fn>).mockResolvedValue(user);
  (consumeRateLimit as ReturnType<typeof vi.fn>).mockResolvedValue({ allowed: true, remaining: 3, resetAt: Date.now() + 60_000 });
  process.env.MAF_ADMIN_EMAILS = 'admin@example.com';
  process.env.OPENCODE_API_KEY = 'test-key';
});

afterEach(() => {
  vi.restoreAllMocks();
  for (const [key, value] of Object.entries(env)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

describe('check-name, cancel, and client errors', () => {
  test('check-name authenticates, limits, and stores only an http reference', async () => {
    const { POST } = await import('@/app/api/check-name/route');
    (stackServerApp.getUser as ReturnType<typeof vi.fn>).mockResolvedValueOnce(null);
    expect((await POST(jsonRequest('https://factory.example/api/check-name', { name: 'notes' }) as never)).status).toBe(401);

    (consumeRateLimit as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      allowed: false, remaining: 0, resetAt: Date.now() + 3_000, bucket: 'check-name',
    });
    expect((await POST(jsonRequest('https://factory.example/api/check-name', { name: 'notes' }) as never)).status).toBe(429);

    expect((await POST(jsonRequest('https://factory.example/api/check-name', { name: 'Bad Name' }) as never)).status).toBe(400);

    (projectExists as ReturnType<typeof vi.fn>).mockResolvedValueOnce(true);
    expect((await POST(jsonRequest('https://factory.example/api/check-name', { name: 'notes' }) as never)).status).toBe(409);

    const reserved = await POST(jsonRequest('https://factory.example/api/check-name', {
      name: 'Notes',
      prompt: 'a notes app',
      referenceUrl: 'javascript:alert(1)',
    }) as never);
    expect(reserved.status).toBe(200);
    expect(reserveProjectName).toHaveBeenCalledWith(expect.objectContaining({
      projectName: 'notes',
      prompt: 'a notes app',
      referenceUrl: undefined,
    }));

    (reserveProjectName as ReturnType<typeof vi.fn>).mockResolvedValueOnce(false);
    expect((await POST(jsonRequest('https://factory.example/api/check-name', { name: 'notes', prompt: 'again' }) as never)).status).toBe(409);
  });

  test('cancel validates the body and returns the run error', async () => {
    const { POST } = await import('@/app/api/runs/cancel/route');
    (stackServerApp.getUser as ReturnType<typeof vi.fn>).mockResolvedValueOnce(null);
    expect((await POST(jsonRequest('https://factory.example/cancel', { projectName: 'demo', runId: 'run-1' }))).status).toBe(401);
    expect((await POST(jsonRequest('https://factory.example/cancel', { projectName: '' }))).status).toBe(400);
    (cancelProjectRun as ReturnType<typeof vi.fn>).mockRejectedValueOnce(new Error('Project not found'));
    const missing = await POST(jsonRequest('https://factory.example/cancel', { projectName: 'demo', runId: 'run-1' }));
    expect(missing.status).toBe(400);
    expect(await missing.json()).toMatchObject({ error: 'Project not found' });
    expect((await POST(jsonRequest('https://factory.example/cancel', { projectName: 'demo', runId: 'run-1' }))).status).toBe(200);
  });

  test('client errors stay off the webhook unless someone is signed in', async () => {
    const { POST } = await import('@/app/api/client-error/route');
    expect((await POST(new Request('https://factory.example/client-error', { method: 'POST', body: 'x'.repeat(4_001) }))).status).toBe(413);
    expect((await POST(new Request('https://factory.example/client-error', { method: 'POST', body: '{' }))).status).toBe(400);
    expect((await POST(new Request('https://factory.example/client-error', { method: 'POST', body: '{"message":"x"}' }))).status).toBe(400);

    (stackServerApp.getUser as ReturnType<typeof vi.fn>).mockRejectedValueOnce(new Error('no session'));
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const body = JSON.stringify({ message: 'boom', boundary: 'page', path: '/edit/demo' });
    expect((await POST(new Request('https://factory.example/client-error', { method: 'POST', body }))).status).toBe(204);
    expect(reportError).not.toHaveBeenCalled();
    expect(error).toHaveBeenCalled();

    (stackServerApp.getUser as ReturnType<typeof vi.fn>).mockResolvedValueOnce(user);
    expect((await POST(new Request('https://factory.example/client-error', { method: 'POST', body }))).status).toBe(204);
    expect(reportError).toHaveBeenCalledWith('boom', expect.objectContaining({ userId: 'user-1', source: 'client:page' }));
    error.mockRestore();
  });
});

describe('status, health, and admin gates', () => {
  test('AI status is signed-in and fails when every provider is down', async () => {
    const { GET } = await import('@/app/api/ai/status/route');
    (stackServerApp.getUser as ReturnType<typeof vi.fn>).mockResolvedValueOnce(null);
    expect((await GET()).status).toBe(401);

    delete process.env.OPENCODE_API_KEY;
    delete process.env.AI_GATEWAY_API_KEY;
    expect((await GET()).status).toBe(503);

    process.env.OPENCODE_API_KEY = 'test-key';
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({ data: [] }));
    expect((await GET()).status).toBe(200);

    vi.mocked(fetch).mockRejectedValue(new Error('down'));
    expect((await GET()).status).toBe(503);
  });

  test('health reports liveness without a dependency and admin status checks the allowlist', async () => {
    const health = await import('@/app/api/health/route');
    process.env.VERCEL_GIT_COMMIT_SHA = 'abcdef1234567';
    const live = health.GET();
    expect(live.headers.get('Cache-Control')).toBe('no-store');
    expect(await live.json()).toEqual({ ok: true, commit: 'abcdef1' });

    const status = await import('@/app/api/admin/status/route');
    (stackServerApp.getUser as ReturnType<typeof vi.fn>).mockResolvedValueOnce(null);
    expect((await status.GET()).status).toBe(401);
    const member = await status.GET();
    expect(await member.json()).toMatchObject({ authenticated: true, isAdmin: false, email: 'user@example.com' });
    (stackServerApp.getUser as ReturnType<typeof vi.fn>).mockResolvedValueOnce({ ...admin, primaryEmailVerified: false });
    expect(await (await status.GET()).json()).toMatchObject({ isAdmin: false });
    (stackServerApp.getUser as ReturnType<typeof vi.fn>).mockResolvedValueOnce(admin);
    expect(await (await status.GET()).json()).toMatchObject({ isAdmin: true });
  });

  test('admin audit clamps the limit and hides the log from non-admins', async () => {
    const { GET } = await import('@/app/api/admin/audit/route');
    (stackServerApp.getUser as ReturnType<typeof vi.fn>).mockResolvedValueOnce({ id: 'user-1' });
    expect((await GET(new Request('https://factory.example/api/admin/audit'))).status).toBe(401);
    expect((await GET(new Request('https://factory.example/api/admin/audit'))).status).toBe(403);
    (stackServerApp.getUser as ReturnType<typeof vi.fn>).mockResolvedValue(admin);
    await GET(new Request('https://factory.example/api/admin/audit?limit=0'));
    expect(listAIAdminAudit).toHaveBeenCalledWith({ limit: 1 });
    await GET(new Request('https://factory.example/api/admin/audit?limit=500'));
    expect(listAIAdminAudit).toHaveBeenCalledWith({ limit: 100 });
    (listAIAdminAudit as ReturnType<typeof vi.fn>).mockRejectedValueOnce(new Error('down'));
    expect((await GET(new Request('https://factory.example/api/admin/audit'))).status).toBe(500);
  });

  test('integration status adds the OAuth flag and the token route stores the first account', async () => {
    const status = await import('@/app/api/integrations/status/route');
    (stackServerApp.getUser as ReturnType<typeof vi.fn>).mockResolvedValueOnce(null);
    expect((await status.GET()).status).toBe(401);
    expect(await (await status.GET()).json()).toMatchObject({ githubConnected: true, cloudflareOAuthConfigured: false });

    const token = await import('@/app/api/integrations/cloudflare/token/route');
    const secret = 'cf-token-value-1234567890';
    (stackServerApp.getUser as ReturnType<typeof vi.fn>).mockResolvedValueOnce(null);
    expect((await token.POST(jsonRequest('https://factory.example/token', { token: secret }))).status).toBe(401);
    expect((await token.POST(jsonRequest('https://factory.example/token', { token: 'short' }))).status).toBe(400);
    (listCloudflareAccounts as ReturnType<typeof vi.fn>).mockResolvedValueOnce([]);
    expect((await token.POST(jsonRequest('https://factory.example/token', { token: secret }))).status).toBe(400);
    (listCloudflareAccounts as ReturnType<typeof vi.fn>).mockRejectedValueOnce(new Error('Cloudflare rejected that token'));
    expect((await token.POST(jsonRequest('https://factory.example/token', { token: secret }))).status).toBe(400);
    (listCloudflareAccounts as ReturnType<typeof vi.fn>).mockResolvedValueOnce([{ id: 'a1', name: 'First' }, { id: 'a2', name: 'Second' }]);
    const saved = await token.POST(jsonRequest('https://factory.example/token', { token: secret }));
    const payload = await saved.json();
    expect(payload).toEqual({ account: { id: 'a1', name: 'First' } });
    expect(JSON.stringify(payload)).not.toContain(secret);
    expect(upsertIntegrationTokens).toHaveBeenCalledWith({
      cloudflareApiToken: secret,
      cloudflareAccountId: 'a1',
      cloudflareAccountName: 'First',
    });
  });
});

describe('GitHub repo check and org list', () => {
  test('checks availability without treating a provider error as free', async () => {
    const { GET } = await import('@/app/api/integrations/github/check-repo/route');
    (stackServerApp.getUser as ReturnType<typeof vi.fn>).mockResolvedValueOnce(null);
    expect((await GET(new Request('https://factory.example/check'))).status).toBe(401);
    expect((await GET(new Request('https://factory.example/check'))).status).toBe(400);
    (getIntegrationTokens as ReturnType<typeof vi.fn>).mockResolvedValue({ githubAccessToken: 'gho_token' });
    const fetchMock = vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(Response.json({ login: 'acme' }))
      .mockResolvedValueOnce(new Response('missing', { status: 404 }));
    expect((await GET(new Request('https://factory.example/check?name=my app'))).status).toBe(400);
    expect((await GET(new Request('https://factory.example/check?name=app&owner=../evil'))).status).toBe(400);
    expect(fetchMock).not.toHaveBeenCalled();
    const free = await GET(new Request('https://factory.example/check?name=my-app'));
    expect(await free.json()).toEqual({ available: true, owner: 'acme' });
    expect(String(fetchMock.mock.calls[1]?.[0])).toContain('/repos/acme/my-app');

    fetchMock.mockResolvedValueOnce(Response.json({ id: 1 }));
    expect(await (await GET(new Request('https://factory.example/check?name=app&owner=acme'))).json()).toMatchObject({ available: false });

    fetchMock.mockResolvedValueOnce(new Response('rate limit', { status: 403 }));
    const failed = await GET(new Request('https://factory.example/check?name=app&owner=acme'));
    expect(failed.status).toBe(502);
    const failedText = await failed.text();
    expect(JSON.parse(failedText)).toMatchObject({ error: 'GitHub API error' });
    expect(failedText).not.toContain('rate limit');
  });

  test('lists org logins and does not call GitHub without a token', async () => {
    const { GET } = await import('@/app/api/integrations/github/orgs/route');
    (getIntegrationTokens as ReturnType<typeof vi.fn>).mockResolvedValueOnce(null);
    expect((await GET()).status).toBe(400);
    (getIntegrationTokens as ReturnType<typeof vi.fn>).mockResolvedValue({ githubAccessToken: 'gho_token' });
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(Response.json([{ login: 'acme', id: 1 }, { login: 'other', id: 2 }]));
    expect(await (await GET()).json()).toEqual({ orgs: ['acme', 'other'] });
    vi.mocked(fetch).mockResolvedValueOnce(new Response('nope', { status: 401 }));
    expect((await GET()).status).toBe(502);
  });
});
