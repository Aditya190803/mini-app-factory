import { getFunctionName } from 'convex/server';
import { isE2eAuthEnabled } from '@/lib/e2e-auth';
import { callE2eConvex } from './convex-remote';
import { userIdFromE2eToken } from './users';

/**
 * Replaces `convex/browser` only when the dev server was started with the e2e
 * seam. Calls the local Convex process. Production builds do not install this alias.
 */
export class ConvexHttpClient {
  private token: string | null = null;

  constructor(_url: string) {
    if (!isE2eAuthEnabled()) {
      throw new Error('E2E Convex client is disabled');
    }
  }

  setAuth(token: string) {
    this.token = token;
  }

  clearAuth() {
    this.token = null;
  }

  private call(kind: 'query' | 'mutation' | 'action', ref: Parameters<typeof getFunctionName>[0], args: unknown) {
    return callE2eConvex(kind, getFunctionName(ref), args ?? {}, userIdFromE2eToken(this.token));
  }

  query(ref: Parameters<typeof getFunctionName>[0], args?: unknown) {
    return this.call('query', ref, args);
  }

  mutation(ref: Parameters<typeof getFunctionName>[0], args?: unknown) {
    return this.call('mutation', ref, args);
  }

  action(ref: Parameters<typeof getFunctionName>[0], args?: unknown) {
    return this.call('action', ref, args);
  }
}
