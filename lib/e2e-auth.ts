/**
 * Dev-only switch for the authenticated Playwright seam.
 *
 * The seam is off unless every condition holds:
 * - `NODE_ENV` is not `production` (Next inlines this in production builds, and
 *   `next start` refuses to boot with any other value).
 * - `MAF_E2E_AUTH` is exactly `1`.
 * - The process was not started as `next build` or `next start`.
 *
 * A production build therefore cannot turn the seam on by setting the variable.
 */
export const E2E_AUTH_COOKIE = 'maf_e2e_user';
export const E2E_AUTH_ENV = 'MAF_E2E_AUTH';

const BLOCKED_COMMANDS = new Set(['build', 'start']);

export function isE2eAuthEnabled(
  env: NodeJS.ProcessEnv = process.env,
  argv: readonly string[] = process.argv,
): boolean {
  if (env.NODE_ENV === 'production') return false;
  if (env[E2E_AUTH_ENV] !== '1') return false;
  if (argv.some((arg) => BLOCKED_COMMANDS.has(arg))) return false;
  return true;
}
