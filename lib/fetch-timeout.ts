/**
 * Timeouts for outbound provider calls.
 *
 * Cloudflare, GitHub, and Netlify requests used to wait on the platform's default fetch
 * timeout. A stalled provider then held the route, and the user's token, until the process
 * gave up. JSON calls get a short budget; uploads get a longer one.
 */

export const PROVIDER_TIMEOUT_MS = 20_000;
export const PROVIDER_UPLOAD_TIMEOUT_MS = 120_000;

export function providerTimeoutMs(init?: RequestInit): number {
  const body = init?.body;
  if (body == null) return PROVIDER_TIMEOUT_MS;
  if (typeof body === 'string') return body.length > 256_000 ? PROVIDER_UPLOAD_TIMEOUT_MS : PROVIDER_TIMEOUT_MS;
  if (typeof URLSearchParams !== 'undefined' && body instanceof URLSearchParams) return PROVIDER_TIMEOUT_MS;
  return PROVIDER_UPLOAD_TIMEOUT_MS;
}

/** The caller's signal, aborted as well when the provider budget runs out. */
export function providerSignal(init?: RequestInit, timeoutMs = providerTimeoutMs(init)): AbortSignal {
  const timeout = AbortSignal.timeout(timeoutMs);
  return init?.signal ? AbortSignal.any([init.signal, timeout]) : timeout;
}
