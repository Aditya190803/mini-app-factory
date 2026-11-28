import { cookies } from 'next/headers';
import { E2E_AUTH_COOKIE, isE2eAuthEnabled } from '@/lib/e2e-auth';
import { e2eUser } from './users';

/** Server session for the e2e stub. Missing or unknown cookies are signed out. */
export async function readE2eServerUser() {
  if (!isE2eAuthEnabled()) return null;
  try {
    const jar = await cookies();
    return e2eUser(jar.get(E2E_AUTH_COOKIE)?.value);
  } catch {
    return null;
  }
}
