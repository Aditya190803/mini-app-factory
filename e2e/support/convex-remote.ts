/**
 * The in-process Convex backend runs in its own Bun process (`scripts/e2e-convex.ts`).
 * Next never imports `convex-test`: Turbopack cannot bundle that package.
 */

export function e2eConvexOrigin(env: NodeJS.ProcessEnv = process.env): string {
  return env.E2E_CONVEX_ORIGIN ?? 'http://127.0.0.1:3198';
}

export async function callE2eConvex(
  kind: 'query' | 'mutation' | 'action',
  name: string,
  args: unknown,
  userId: string | null,
): Promise<unknown> {
  const response = await fetch(`${e2eConvexOrigin()}/dispatch`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ kind, name, args: args ?? {}, userId }),
  });
  const body = (await response.json().catch(() => ({}))) as { value?: unknown; error?: unknown };
  if (!response.ok) {
    throw new Error(typeof body.error === 'string' ? body.error : 'E2E Convex call failed');
  }
  return body.value;
}
