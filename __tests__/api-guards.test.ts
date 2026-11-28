import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { CloudflareApiError } from '@/lib/cloudflare';
import { GitHubApiError } from '@/lib/github';
import { NetlifyApiError } from '@/lib/netlify';

const clients = vi.hoisted(() => [] as Array<{ url: string; token?: string }>);

vi.mock('convex/browser', () => ({
  ConvexHttpClient: class {
    url: string;
    token?: string;
    constructor(url: string) {
      this.url = url;
      clients.push(this);
    }
    setAuth(token: string) {
      this.token = token;
    }
  },
}));
vi.mock('@/stack/server', () => ({ stackServerApp: { getUser: vi.fn() } }));

import { stackServerApp } from '@/stack/server';
import { apiError, upstreamErrorResponse, withRoute } from '@/lib/api-route';
import { apiFetch, readApiError, readApiResponse } from '@/lib/api-fetch';
import { reportError } from '@/lib/error-reporting';
import { getAuthedConvexClient, getPublicConvexClient } from '@/lib/convex-server';
import { classifyGenerationError } from '@/lib/generate-run';
import { classifyTransformError } from '@/lib/transform-run';
import { DEFAULT_AI_ADMIN_CONFIG } from '@/lib/ai-admin-config';
import { isModelPermitted, usesOwnKeys } from '@/lib/ai-client';

beforeEach(() => {
  clients.length = 0;
  vi.mocked(stackServerApp.getUser).mockReset();
  delete process.env.ERROR_REPORT_WEBHOOK_URL;
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('upstream errors', () => {
  test('keeps the provider status meaningful', async () => {
    const forbidden = await upstreamErrorResponse(new CloudflareApiError('auth failed', 401), 'fallback').json();
    expect(forbidden).toMatchObject({ code: 'UPSTREAM_FORBIDDEN' });
    expect(upstreamErrorResponse(new GitHubApiError(404, 'missing'), 'fallback').status).toBe(404);
    expect(upstreamErrorResponse(new NetlifyApiError(409, 'conflict'), 'fallback').status).toBe(409);
    expect(upstreamErrorResponse(new CloudflareApiError('slow', 429), 'fallback').status).toBe(429);
    expect(upstreamErrorResponse(new GitHubApiError(503, 'down'), 'fallback').status).toBe(502);
    expect(upstreamErrorResponse(new NetlifyApiError(422, 'rejected'), 'fallback').status).toBe(400);
    expect(upstreamErrorResponse(new Error('boom'), 'fallback').status).toBe(500);
    expect(apiError(400, 'nope', 'INVALID_REQUEST', { requestId: 'r' }).status).toBe(400);
  });

  test('withRoute reports an unexpected throw and maps a provider error', async () => {
    const reported = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const handler = withRoute('demo', async () => {
      throw new Error('database exploded');
    });
    const response = await handler(new Request('https://factory.example/api/demo'), {});
    expect(response.status).toBe(500);
    const body = await response.json();
    expect(body.code).toBe('INTERNAL_ERROR');
    expect(body.requestId).toEqual(expect.any(String));
    expect(reported).toHaveBeenCalled();

    const provider = withRoute('demo', async () => {
      throw new GitHubApiError(403, 'resource not accessible');
    });
    expect((await provider(new Request('https://factory.example/api/demo'), {})).status).toBe(403);
  });
});

describe('reportError', () => {
  test('posts once per failure and never throws', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null, { status: 204 }));
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    process.env.ERROR_REPORT_WEBHOOK_URL = 'https://hooks.example/error';
    await reportError(new Error('provider down'), { source: 'generate', requestId: 'r1', path: '/api/generate' });
    await reportError(new Error('provider down'), { source: 'generate' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body)).text).toContain('provider down');

    fetchMock.mockRejectedValue(new Error('webhook down'));
    await expect(reportError('a different failure', { source: 'deploy' })).resolves.toBeUndefined();
    expect(logged).toHaveBeenCalled();
  });
});

describe('apiFetch', () => {
  test('returns JSON, treats 204 as empty, and keeps the route error code', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(Response.json({ ok: true }))
      .mockResolvedValueOnce(new Response(null, { status: 204 }))
      .mockResolvedValueOnce(Response.json({ error: 'slow down', code: 'QUOTA_EXCEEDED', retryAfter: 5, requestId: 'r' }, { status: 429 }));

    await expect(apiFetch<{ ok: boolean }>('/api/demo', { json: { name: 'a' } })).resolves.toEqual({ ok: true });
    expect(fetchMock.mock.calls[0]?.[1]).toMatchObject({
      body: JSON.stringify({ name: 'a' }),
      headers: expect.objectContaining({ 'Content-Type': 'application/json' }),
    });
    await expect(apiFetch('/api/demo')).resolves.toBeUndefined();

    await expect(apiFetch('/api/demo')).rejects.toMatchObject({
      message: 'slow down',
      status: 429,
      code: 'QUOTA_EXCEEDED',
      retryAfter: 5,
      requestId: 'r',
    });

    const plain = new Response('nope', { status: 500 });
    await expect(readApiError(plain)).resolves.toMatchObject({ message: 'Request failed (500)', status: 500 });
    const fallback = Response.json({ message: 'not this' }, { status: 400 });
    await expect(readApiResponse(fallback, 'Saved copy')).rejects.toMatchObject({ message: 'not this' });
  });
});

describe('Convex clients', () => {
  test('refuses an anonymous caller and does not share a client between requests', async () => {
    const getUser = stackServerApp.getUser as ReturnType<typeof vi.fn>;
    getUser.mockResolvedValueOnce(null);
    await expect(getAuthedConvexClient()).rejects.toThrow(/authenticated user/);

    getUser.mockResolvedValueOnce({ getAccessToken: async () => null });
    await expect(getAuthedConvexClient()).rejects.toThrow(/access token/);

    getUser.mockResolvedValueOnce({ getAccessToken: async () => 'token-a' });
    getUser.mockResolvedValueOnce({ getAccessToken: async () => 'token-b' });
    await getAuthedConvexClient();
    await getAuthedConvexClient();
    expect(clients.map((client) => client.token)).toEqual(['token-a', 'token-b']);
    expect(clients[0]).not.toBe(clients[1]);

    getPublicConvexClient();
    expect(clients).toHaveLength(3);
    expect(clients[2]?.token).toBeUndefined();
  });
});

describe('run error classification', () => {
  test('classifies generation failures the product can act on', () => {
    expect(classifyGenerationError(new Error('Missing AI provider key')).code).toBe('ENV_MISSING');
    expect(classifyGenerationError('The build ran out of time budget').code).toBe('RUN_TIMEOUT');
    expect(classifyGenerationError('unauthorized').code).toBe('AI_AUTH_ERROR');
    expect(classifyGenerationError('OpenCode rate-limited the request').code).toBe('AI_PROVIDER_ERROR');
    expect(classifyGenerationError('request timed out').code).toBe('AI_TIMEOUT');
    expect(classifyGenerationError('connect ECONNREFUSED').code).toBe('AI_NETWORK_ERROR');
    expect(classifyGenerationError('Failed to save project').code).toBe('SAVE_FAILED');
    expect(classifyGenerationError('something else').code).toBe('AI_ERROR');
  });

  test('classifies transform failures', () => {
    expect(classifyTransformError(new Error('Transform cancelled')).code).toBe('ABORTED');
    expect(classifyTransformError('files changed while the AI was working').code).toBe('CONFLICT');
    expect(classifyTransformError('time budget exceeded').code).toBe('TIMEOUT');
    expect(classifyTransformError('invalid tool calls payload').code).toBe('INVALID_TOOL_CALL');
    expect(classifyTransformError('nope').code).toBe('TRANSFORM_ERROR');
  });
});

describe('model permission', () => {
  test('allows any model on the caller key and only the admin list on the platform key', () => {
    expect(usesOwnKeys(undefined)).toBe(false);
    expect(usesOwnKeys({ adminConfig: DEFAULT_AI_ADMIN_CONFIG, byokConfig: { opencode: 'key' } })).toBe(true);
    expect(isModelPermitted(undefined, 'gateway', DEFAULT_AI_ADMIN_CONFIG.providers.gateway.defaultModel)).toBe(true);
    expect(isModelPermitted(undefined, 'gateway', 'tab_hidden')).toBe(false);
    expect(isModelPermitted(
      { adminConfig: DEFAULT_AI_ADMIN_CONFIG, byokConfig: { opencode: 'key' } },
      'opencode',
      'any-model'
    )).toBe(true);
    expect(isModelPermitted(
      { adminConfig: DEFAULT_AI_ADMIN_CONFIG, byokConfig: { opencode: 'key' } },
      'gateway',
      'tab_hidden'
    )).toBe(false);
  });
});
