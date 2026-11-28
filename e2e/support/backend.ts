import { convexTest, type TestConvex } from 'convex-test';
import { makeFunctionReference } from 'convex/server';
import type { UserIdentity } from 'convex/server';
import schema from '../../convex/schema';
import { isE2eAuthEnabled } from '../../lib/e2e-auth';
import { E2E_USERS, isE2EUserId, type E2EUserId } from './users';

/**
 * In-process Convex backend for the authenticated e2e server.
 *
 * The same function modules the deployment runs are executed by convex-test, so
 * role checks are the real ones. Playwright runs this in its own process, and
 * the instance stays on globalThis for that process.
 *
 * Calling it while the seam is off throws. Next never imports this module.
 */

type Backend = TestConvex<typeof schema>;

const globalStore = globalThis as unknown as { __mafE2eBackend?: Backend };

const root = '../../convex';

const modules: Record<string, () => Promise<unknown>> = {
  [`${root}/_generated/server.js`]: () => import('../../convex/_generated/server.js'),
  [`${root}/aiSettings.ts`]: () => import('../../convex/aiSettings'),
  [`${root}/alerts.ts`]: () => import('../../convex/alerts'),
  [`${root}/collaboration.ts`]: () => import('../../convex/collaboration'),
  [`${root}/components.ts`]: () => import('../../convex/components'),
  [`${root}/conversations.ts`]: () => import('../../convex/conversations'),
  [`${root}/deployments.ts`]: () => import('../../convex/deployments'),
  [`${root}/files.ts`]: () => import('../../convex/files'),
  [`${root}/integrations.ts`]: () => import('../../convex/integrations'),
  [`${root}/migrations.ts`]: () => import('../../convex/migrations'),
  [`${root}/projects.ts`]: () => import('../../convex/projects'),
  [`${root}/rateLimits.ts`]: () => import('../../convex/rateLimits'),
};

function backend(): Backend {
  if (!isE2eAuthEnabled()) {
    throw new Error('E2E Convex backend is disabled');
  }
  if (!globalStore.__mafE2eBackend) {
    globalStore.__mafE2eBackend = convexTest(schema, modules);
  }
  return globalStore.__mafE2eBackend;
}

function identityFor(userId: E2EUserId): Partial<UserIdentity> {
  const user = E2E_USERS[userId];
  return { subject: user.id, email: user.email, emailVerified: true };
}

let tail: Promise<void> = Promise.resolve();

function exclusive<T>(fn: () => Promise<T>): Promise<T> {
  const run = tail.then(fn, fn);
  tail = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}

export type E2EConvexKind = 'query' | 'mutation' | 'action';

export function dispatchE2eConvex(
  kind: E2EConvexKind,
  name: string,
  args: unknown,
  userId: string | null,
): Promise<unknown> {
  return exclusive(async () => {
    const t = backend();
    const caller = isE2EUserId(userId) ? t.withIdentity(identityFor(userId)) : t;
    const payload = (args ?? {}) as Record<string, unknown>;
    if (kind === 'query') return caller.query(makeFunctionReference<'query'>(name), payload);
    if (kind === 'mutation') return caller.mutation(makeFunctionReference<'mutation'>(name), payload);
    return caller.action(makeFunctionReference<'action'>(name), payload);
  });
}
