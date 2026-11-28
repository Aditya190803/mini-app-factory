import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

vi.mock('server-only', () => ({}));
vi.mock('@/stack/server', () => ({ stackServerApp: { getUser: vi.fn() } }));
vi.mock('@/lib/rate-limit', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/rate-limit')>();
  return { ...actual, consumeRateLimit: vi.fn() };
});
vi.mock('@/lib/ai-settings-store', () => ({ getPersistedAISettings: vi.fn() }));

const { stackServerApp } = await import('@/stack/server');
const { consumeRateLimit } = await import('@/lib/rate-limit');
const { getPersistedAISettings } = await import('@/lib/ai-settings-store');

const KEY = 'sk-live-secret-value';

function post(body: unknown) {
  return new Request('https://factory.example/api/ai/validate-key', {
    method: 'POST',
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  (stackServerApp.getUser as ReturnType<typeof vi.fn>).mockResolvedValue({ id: 'user-1' });
  (consumeRateLimit as ReturnType<typeof vi.fn>).mockResolvedValue({ allowed: true, remaining: 4, resetAt: Date.now() + 60_000 });
  (getPersistedAISettings as ReturnType<typeof vi.fn>).mockResolvedValue({ byokConfig: { opencode: KEY } });
  process.env.AI_GATEWAY_BASE_URL = 'https://gateway.example/v1';
});

afterEach(() => {
  vi.restoreAllMocks();
  delete process.env.AI_GATEWAY_BASE_URL;
});

describe('POST /api/ai/validate-key', () => {
  test('requires a signed-in user and a rate-limit slot before it calls a provider', async () => {
    const { POST } = await import('@/app/api/ai/validate-key/route');
    (stackServerApp.getUser as ReturnType<typeof vi.fn>).mockResolvedValueOnce(null);
    expect((await POST(post({ providerId: 'opencode', apiKey: KEY }))).status).toBe(401);

    (consumeRateLimit as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      allowed: false,
      remaining: 0,
      resetAt: Date.now() + 5_000,
      bucket: 'validate-key',
    });
    const limited = await POST(post({ providerId: 'opencode', apiKey: KEY }));
    expect(limited.status).toBe(429);
    expect(limited.headers.get('Retry-After')).toBe('5');
    expect(getPersistedAISettings).not.toHaveBeenCalled();
  });

  test('rejects a bad payload, an unknown provider, and a missing stored key', async () => {
    const { POST } = await import('@/app/api/ai/validate-key/route');
    expect((await POST(post({ providerId: 'opencode', apiKey: KEY, useStored: true }))).status).toBe(400);
    expect((await POST(post({ providerId: 'anthropic', apiKey: KEY }))).status).toBe(400);
    (getPersistedAISettings as ReturnType<typeof vi.fn>).mockResolvedValueOnce({ byokConfig: {} });
    const missing = await POST(post({ providerId: 'opencode', useStored: true }));
    expect(missing.status).toBe(400);
    expect(await missing.json()).toMatchObject({ error: 'No saved key for this provider' });
  });

  test('refuses the gateway when the server has no base URL', async () => {
    delete process.env.AI_GATEWAY_BASE_URL;
    const { POST } = await import('@/app/api/ai/validate-key/route');
    const response = await POST(post({ providerId: 'gateway', apiKey: KEY }));
    expect(response.status).toBe(400);
    expect(await response.text()).not.toContain(KEY);
  });

  test('reports a rejected key, a network failure, and a reachable stored key', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json({ error: 'bad' }, { status: 401 }));
    const { POST } = await import('@/app/api/ai/validate-key/route');
    const rejected = await POST(post({ providerId: 'opencode', apiKey: KEY }));
    expect(rejected.status).toBe(400);
    expect(await rejected.json()).toMatchObject({ error: 'Provider rejected key (HTTP 401)' });
    expect(fetchMock.mock.calls[0]?.[1]).toMatchObject({
      headers: { Authorization: `Bearer ${KEY}` },
    });
    expect(String(fetchMock.mock.calls[0]?.[0])).toBe('https://opencode.ai/zen/v1/models');

    fetchMock.mockRejectedValueOnce(new Error('connect ECONNREFUSED'));
    expect((await POST(post({ providerId: 'opencode', apiKey: KEY }))).status).toBe(502);

    fetchMock.mockImplementation(async () => Response.json({ data: [] }));
    const ok = await POST(post({ providerId: 'opencode', useStored: true }));
    expect(ok.status).toBe(200);
    expect(await ok.json()).toMatchObject({ ok: true });
    expect(getPersistedAISettings).toHaveBeenCalled();
  });
});
