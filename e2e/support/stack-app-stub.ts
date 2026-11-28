import { isE2EUserId } from './users';
import { E2E_AUTH_COOKIE } from '@/lib/e2e-auth';

/**
 * `StackClientApp` is constructed from server modules (`stack/client.tsx`, the
 * root layout). It stays free of client hooks so those imports keep working.
 * The token it returns is only read in the browser.
 */

function readCookieId(): string | null {
  if (typeof document === 'undefined') return null;
  const match = document.cookie.match(new RegExp(`(?:^|; )${E2E_AUTH_COOKIE}=([^;]*)`));
  return match?.[1] ? decodeURIComponent(match[1]) : null;
}

export class StackClientApp {
  constructor(_options?: unknown) {}

  getConvexClientAuth(_options?: unknown) {
    return async () => {
      const id = readCookieId();
      return isE2EUserId(id) ? `e2e:${id}` : null;
    };
  }
}
