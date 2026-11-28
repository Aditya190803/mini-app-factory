import { describe, expect, it, vi } from 'vitest';
import { fetchExaUrlContext, formatExaContextForPrompt } from '@/lib/exa-url-context';
import { isHttpUrl, normalizeReferenceUrl, publicReferenceUrl } from '@/lib/url-reference';

describe('url-reference', () => {
  it('normalizes bare domains', () => {
    expect(normalizeReferenceUrl('example.com')).toBe('https://example.com');
  });

  it('detects http urls in description slot', () => {
    expect(isHttpUrl('https://stripe.com')).toBe(true);
    expect(isHttpUrl('not a url')).toBe(false);
  });

  it.each([
    'http://127.0.0.1/latest',
    'http://169.254.169.254/latest/meta-data',
    'http://10.0.0.5/',
    'http://192.168.1.1/',
    'http://localhost/admin',
    'http://127.1/',
    'http://[::1]/',
    'https://user:pass@example.com/',
    'http://metadata.google.internal/',
  ])('rejects private reference %s', (raw) => {
    expect(publicReferenceUrl(raw)).toBeNull();
  });

  it('accepts a public reference url', () => {
    expect(publicReferenceUrl('example.com')).toBe('https://example.com/');
  });

  it('does not ask Exa to fetch a private host or echo an error body', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch');
    try {
      await expect(fetchExaUrlContext('http://169.254.169.254/latest', 'exa-key')).rejects.toThrow(/public http/);
      expect(fetchMock).not.toHaveBeenCalled();

      fetchMock.mockResolvedValueOnce(new Response('api_key=exa-secret-value', { status: 500 }));
      const error = await fetchExaUrlContext('https://example.com', 'exa-key').catch((err: unknown) => err);
      expect(error).toBeInstanceOf(Error);
      expect((error as Error).message).toBe('Exa API error (500)');
      expect((error as Error).message).not.toContain('exa-secret-value');
    } finally {
      fetchMock.mockRestore();
    }
  });

  it('formats exa context for prompts', () => {
    const block = formatExaContextForPrompt({
      url: 'https://example.com',
      title: 'Example',
      text: 'Hello world',
      summary: 'A demo site',
    });
    expect(block).toContain('Reference site');
    expect(block).toContain('Hello world');
  });
});