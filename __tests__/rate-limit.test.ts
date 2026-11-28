import { beforeEach, describe, expect, test, vi } from 'vitest';

const mutation = vi.hoisted(() => vi.fn());

vi.mock('@/lib/convex-server', () => ({
  getAuthedConvexClient: vi.fn(async () => ({ mutation })),
}));

import { aiQuotaBuckets, consumeRateLimit, rateLimitedResponse } from '@/lib/rate-limit';

beforeEach(() => {
  mutation.mockReset();
});

describe('consumeRateLimit', () => {
  test('charges the extra AI quotas in the same Convex mutation', async () => {
    mutation.mockResolvedValue({ allowed: true, remaining: 9, resetAt: 50, bucket: 'generate' });

    await expect(consumeRateLimit('generate', 'user-1', ['ai-daily', 'ai-monthly'])).resolves.toMatchObject({
      allowed: true,
      remaining: 9,
    });
    expect(mutation).toHaveBeenCalledWith(expect.anything(), {
      bucket: 'generate',
      also: ['ai-daily', 'ai-monthly'],
    });
  });

  test('omits also when there is no extra bucket', async () => {
    mutation.mockResolvedValue({ allowed: true, remaining: 1, resetAt: 50, bucket: 'deploy' });
    await consumeRateLimit('deploy', 'user-1');
    expect(mutation).toHaveBeenCalledWith(expect.anything(), { bucket: 'deploy' });
  });

  test('fails closed when Convex cannot record the charge', async () => {
    mutation.mockRejectedValue(new Error('convex down'));
    const result = await consumeRateLimit('generate', 'user-1', ['ai-daily']);
    expect(result.allowed).toBe(false);
    expect(result.remaining).toBe(0);
    expect(result.bucket).toBe('generate');
    expect(result.resetAt).toBeGreaterThan(Date.now());
  });
});

describe('aiQuotaBuckets', () => {
  test('skips the shared quota when the caller pays with their own key', () => {
    expect(aiQuotaBuckets(true)).toEqual([]);
    expect(aiQuotaBuckets(false)).toEqual(['ai-daily', 'ai-monthly']);
  });
});

describe('rateLimitedResponse', () => {
  test('tells a quota exhaustion apart from a burst limit', async () => {
    const daily = rateLimitedResponse(
      { allowed: false, remaining: 0, resetAt: Date.now() + 5_000, bucket: 'ai-daily' },
      'req-1'
    );
    expect(daily.status).toBe(429);
    expect(daily.headers.get('Retry-After')).toBe('5');
    expect(await daily.json()).toMatchObject({
      code: 'QUOTA_EXCEEDED',
      requestId: 'req-1',
      retryAfter: 5,
    });
    expect((await rateLimitedResponse(
      { allowed: false, remaining: 0, resetAt: Date.now() + 2_000, bucket: 'ai-monthly' }
    ).json()) as { error: string }).toMatchObject({ code: 'QUOTA_EXCEEDED' });

    const burst = await rateLimitedResponse(
      { allowed: false, remaining: 0, resetAt: Date.now() - 10_000, bucket: 'deploy' }
    ).json();
    expect(burst).toMatchObject({ code: 'RATE_LIMITED', retryAfter: 1 });
    expect(burst).not.toHaveProperty('requestId');
  });
});
