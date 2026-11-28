import { describe, expect, test, vi } from 'vitest';

vi.mock('@/stack/server', () => ({ stackServerApp: { getUser: vi.fn(async () => null) } }));

import { POST } from '@/app/api/client-error/route';

function post(body: unknown) {
  return POST(new Request('http://localhost/api/client-error', { method: 'POST', body: JSON.stringify(body) }));
}

describe('POST /api/client-error', () => {
  test('accepts window and rejection reports and rejects an unknown boundary', async () => {
    expect((await post({ message: 'window failed', boundary: 'window' })).status).toBe(204);
    expect((await post({ message: 'rejection failed', boundary: 'rejection' })).status).toBe(204);
    expect((await post({ message: 'nope', boundary: 'other' })).status).toBe(400);
  });
});
