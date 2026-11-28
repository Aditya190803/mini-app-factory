import { describe, expect, test, vi } from 'vitest';

vi.mock('@/stack/server', () => ({ stackServerApp: { getUser: vi.fn() } }));

import { classifyGenerationError } from '@/lib/generate-run';
import { redactSecrets, reportError } from '@/lib/error-reporting';

describe('secret redaction', () => {
  test('removes bearer tokens, provider keys, and ciphertext from text', () => {
    const raw = 'Bearer ghp_abcdefghijklmnopqrstuvwxyz sk-abcdefghijklmnopqrstuvwxyz maf1.abcdefghijklmnop access_token=gho_abcdefghijklmnopqrst';
    const cleaned = redactSecrets(raw);
    expect(cleaned).not.toContain('ghp_abcdefghijklmnopqrstuvwxyz');
    expect(cleaned).not.toContain('sk-abcdefghijklmnopqrstuvwxyz');
    expect(cleaned).not.toContain('maf1.abcdefghijklmnop');
    expect(cleaned).not.toContain('gho_abcdefghijklmnopqrst');
    expect(cleaned).toContain('[redacted]');
  });

  test('reportError logs the redacted message', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      await reportError(new Error('provider said Bearer abcdefghijklmnop'), { source: 'test' });
      expect(JSON.stringify(spy.mock.calls)).not.toContain('abcdefghijklmnop');
    } finally {
      spy.mockRestore();
    }
  });

  test('generation errors shown to the user do not include a provider key', () => {
    const result = classifyGenerationError('model failed sk-abcdefghijklmnopqrstuvwxyz');
    expect(result.message).not.toContain('sk-abcdefghijklmnopqrstuvwxyz');
  });
});
