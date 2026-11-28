import { cookies } from 'next/headers';
import { E2E_AUTH_COOKIE, isE2eAuthEnabled } from '@/lib/e2e-auth';
import { callE2eConvex, e2eConvexOrigin } from '@/e2e/support/convex-remote';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

function closed() {
  return new Response(null, { status: 404 });
}

/**
 * Health check the Playwright dev server waits on. Closed unless the seam is on.
 * A folder named `__e2e` would be private and Next would never route it.
 */
export function GET() {
  if (!isE2eAuthEnabled()) return closed();
  return Response.json({ ok: true, convex: e2eConvexOrigin() });
}

/**
 * Browser half of the e2e Convex client. The signed-in user comes from the
 * cookie, never from the request body. The backend itself is a separate local
 * process so `convex-test` stays out of the Next bundle.
 */
export async function POST(request: Request) {
  if (!isE2eAuthEnabled()) return closed();

  let body: { kind?: unknown; name?: unknown; args?: unknown };
  try {
    body = (await request.json()) as { kind?: unknown; name?: unknown; args?: unknown };
  } catch {
    return Response.json({ error: 'Invalid JSON' }, { status: 400 });
  }

  const kind = body.kind;
  const name = body.name;
  if ((kind !== 'query' && kind !== 'mutation' && kind !== 'action') || typeof name !== 'string' || name.length === 0) {
    return Response.json({ error: 'Invalid request' }, { status: 400 });
  }

  try {
    const jar = await cookies();
    const userId = jar.get(E2E_AUTH_COOKIE)?.value ?? null;
    const value = await callE2eConvex(kind, name, body.args ?? {}, userId);
    return Response.json({ value });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'E2E Convex call failed';
    return Response.json({ error: message }, { status: 400 });
  }
}
