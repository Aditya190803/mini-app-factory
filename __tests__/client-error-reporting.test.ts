/** @vitest-environment happy-dom */
import { describe, expect, test, vi } from 'vitest';
import { installClientErrorReporting } from '@/lib/report-client-error';

describe('client error reporting', () => {
  test('reports window errors and unhandled rejections', async () => {
    const bodies: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      bodies.push(String(init?.body));
      return new Response(null, { status: 204 });
    }));
    Object.defineProperty(navigator, 'sendBeacon', { configurable: true, value: () => false });

    installClientErrorReporting();
    window.dispatchEvent(new ErrorEvent('error', { message: 'boom', error: new Error('window failed') }));
    const rejection = new Event('unhandledrejection');
    Object.defineProperty(rejection, 'reason', { value: new Error('rejection failed') });
    window.dispatchEvent(rejection);

    expect(bodies.some((body) => body.includes('"boundary":"window"') && body.includes('window failed'))).toBe(true);
    expect(bodies.some((body) => body.includes('"boundary":"rejection"') && body.includes('rejection failed'))).toBe(true);
    vi.unstubAllGlobals();
  });
});
