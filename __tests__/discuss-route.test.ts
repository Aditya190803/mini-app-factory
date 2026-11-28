import { beforeEach, describe, expect, test, vi } from 'vitest';

const session = vi.hoisted(() => ({
  sendAndWait: vi.fn(),
  usage: vi.fn(() => ({ inputTokens: 2, outputTokens: 3, model: 'm' })),
  destroy: vi.fn(async () => undefined),
}));

vi.mock('server-only', () => ({}));
vi.mock('@/stack/server', () => ({ stackServerApp: { getUser: vi.fn() } }));
vi.mock('@/lib/projects', () => ({
  getProject: vi.fn(),
  getFiles: vi.fn(async () => [{ path: 'index.html', content: '<h1>Hi</h1>', fileType: 'page', language: 'html' }]),
}));
vi.mock('@/lib/ai-client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/ai-client')>();
  return {
    ...actual,
    getAIClient: vi.fn(async () => ({ createSession: vi.fn(async () => session) })),
    usesOwnKeys: vi.fn(() => false),
  };
});
vi.mock('@/lib/ai-settings-store', () => ({
  getGlobalAdminModelConfig: vi.fn(async () => ({ providers: {}, providerOrder: [] })),
  getPersistedAISettings: vi.fn(async () => ({ byokConfig: {} })),
}));
vi.mock('@/lib/project-runs', () => ({
  createProjectRun: vi.fn(async () => ({ runId: 'run-1', projectId: 'proj-1' })),
  appendProjectMessage: vi.fn(async () => undefined),
  appendProjectRunEvent: vi.fn(async () => undefined),
  finishProjectRun: vi.fn(async () => undefined),
}));
vi.mock('@/lib/rate-limit', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/rate-limit')>();
  return { ...actual, consumeRateLimit: vi.fn() };
});
vi.mock('@/lib/error-reporting', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/error-reporting')>()),
  reportError: vi.fn(),
}));

const { stackServerApp } = await import('@/stack/server');
const { getProject } = await import('@/lib/projects');
const { AIRunStoppedError, usesOwnKeys } = await import('@/lib/ai-client');
const { consumeRateLimit } = await import('@/lib/rate-limit');
const { createProjectRun, finishProjectRun } = await import('@/lib/project-runs');
const { reportError } = await import('@/lib/error-reporting');

const project = { name: 'demo', prompt: 'p', status: 'completed', createdAt: 1, accessRole: 'editor' as const };

function post(body: unknown, signal?: AbortSignal) {
  return new Request('https://factory.example/api/discuss', {
    method: 'POST',
    body: JSON.stringify(body),
    signal,
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  (stackServerApp.getUser as ReturnType<typeof vi.fn>).mockResolvedValue({ id: 'user-1' });
  (getProject as ReturnType<typeof vi.fn>).mockResolvedValue(project);
  (usesOwnKeys as ReturnType<typeof vi.fn>).mockReturnValue(false);
  (consumeRateLimit as ReturnType<typeof vi.fn>).mockResolvedValue({ allowed: true, remaining: 3, resetAt: Date.now() + 60_000 });
  session.sendAndWait.mockResolvedValue({ data: { content: '  The button is in index.html.  ' } });
});

describe('POST /api/discuss', () => {
  test('stops viewers and exhausted quotas before a model call', async () => {
    const { POST } = await import('@/app/api/discuss/route');
    (stackServerApp.getUser as ReturnType<typeof vi.fn>).mockResolvedValueOnce(null);
    expect((await POST(post({ projectName: 'demo', prompt: 'why' }))).status).toBe(401);

    expect((await POST(post({ projectName: 'demo' }))).status).toBe(400);

    (getProject as ReturnType<typeof vi.fn>).mockResolvedValueOnce({ ...project, accessRole: 'viewer' });
    expect((await POST(post({ projectName: 'demo', prompt: 'why' }))).status).toBe(403);
    expect(consumeRateLimit).not.toHaveBeenCalled();

    (consumeRateLimit as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      allowed: false,
      remaining: 0,
      resetAt: Date.now() + 5_000,
      bucket: 'ai-daily',
    });
    const limited = await POST(post({ projectName: 'demo', prompt: 'why' }));
    expect(limited.status).toBe(429);
    expect(await limited.json()).toMatchObject({ code: 'QUOTA_EXCEEDED' });
    expect(createProjectRun).not.toHaveBeenCalled();
    expect(consumeRateLimit).toHaveBeenCalledWith('discuss', 'user-1', ['ai-daily', 'ai-monthly']);
  });

  test('answers from the project files and skips the platform quota for BYOK', async () => {
    (usesOwnKeys as ReturnType<typeof vi.fn>).mockReturnValue(true);
    const { POST } = await import('@/app/api/discuss/route');
    const response = await POST(post({ projectName: 'demo', prompt: 'why', providerId: 'not-a-provider' }));
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ content: 'The button is in index.html.', runId: 'run-1' });
    expect(consumeRateLimit).toHaveBeenCalledWith('discuss', 'user-1', []);
    expect(finishProjectRun).toHaveBeenCalledWith(expect.objectContaining({ status: 'completed', runId: 'run-1' }));
    expect(session.destroy).toHaveBeenCalled();
  });

  test('returns 499 only when the caller aborted, and reports other failures', async () => {
    const { POST } = await import('@/app/api/discuss/route');
    const controller = new AbortController();
    controller.abort();
    session.sendAndWait.mockRejectedValueOnce(new AIRunStoppedError('stopped'));
    const aborted = await POST(post({ projectName: 'demo', prompt: 'why' }, controller.signal));
    expect(aborted.status).toBe(499);
    expect(await aborted.json()).toMatchObject({ code: 'ABORTED' });
    expect(finishProjectRun).toHaveBeenCalledWith(expect.objectContaining({ status: 'cancelled' }));
    expect(reportError).not.toHaveBeenCalled();

    session.sendAndWait.mockRejectedValueOnce(new AIRunStoppedError('timed out'));
    const timedOut = await POST(post({ projectName: 'demo', prompt: 'why' }));
    expect(timedOut.status).toBe(500);
    expect(reportError).toHaveBeenCalled();

    session.sendAndWait.mockRejectedValueOnce(new Error('provider exploded'));
    const failed = await POST(post({ projectName: 'demo', prompt: 'why' }));
    expect(failed.status).toBe(500);
    expect(await failed.json()).toMatchObject({ error: 'provider exploded' });
    expect(finishProjectRun).toHaveBeenCalledWith(expect.objectContaining({ status: 'failed', errorCode: 'DISCUSS_ERROR' }));
  });
});
