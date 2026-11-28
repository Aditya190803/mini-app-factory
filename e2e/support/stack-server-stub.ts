import 'server-only';

import { isE2eAuthEnabled } from '@/lib/e2e-auth';

/**
 * Server half of the `@stackframe/stack` stand-in. `getUser` reads the cookie
 * the sign-in page set. The import of `next/headers` stays inside the method
 * so this class can be constructed while rendering.
 */
export class StackServerApp {
  constructor(_options?: unknown) {}

  async getUser() {
    if (!isE2eAuthEnabled()) return null;
    const { readE2eServerUser } = await import('./read-e2e-user');
    return readE2eServerUser();
  }
}

export function getConvexProvidersConfig(config: { projectId: string }) {
  return [{ applicationID: 'convex', issuer: `https://e2e.invalid/${config.projectId}` }];
}
