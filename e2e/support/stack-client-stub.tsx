'use client';

import { useEffect, useState } from 'react';
import { usePathname } from 'next/navigation';
import { E2E_AUTH_COOKIE } from '@/lib/e2e-auth';
import { E2E_USERS, e2eUser, type E2EUserRecord } from './users';

/**
 * Client half of the `@stackframe/stack` stand-in. Server code must not import
 * this file: `StackServerApp` lives next to it so route handlers can call
 * `getUser()` during a render.
 */

function readCookieId(): string | null {
  if (typeof document === 'undefined') return null;
  const match = document.cookie.match(new RegExp(`(?:^|; )${E2E_AUTH_COOKIE}=([^;]*)`));
  return match?.[1] ? decodeURIComponent(match[1]) : null;
}

function writeCookie(id: string) {
  document.cookie = `${E2E_AUTH_COOKIE}=${encodeURIComponent(id)}; Path=/; SameSite=Lax; Max-Age=86400`;
}

function clearCookie() {
  document.cookie = `${E2E_AUTH_COOKIE}=; Path=/; Max-Age=0`;
}

function safeReturnTo(): string {
  const params = new URLSearchParams(window.location.search);
  const next = params.get('after_auth_return_to') || params.get('returnTo') || '/';
  if (!next.startsWith('/') || next.startsWith('//')) return '/';
  return next;
}

export function useUser(): E2EUserRecord | null | undefined {
  const [user, setUser] = useState<E2EUserRecord | null | undefined>(undefined);

  useEffect(() => {
    const read = () => {
      setUser((current) => {
        const next = e2eUser(readCookieId());
        if (current !== undefined && (current?.id ?? null) === (next?.id ?? null)) return current;
        return next;
      });
    };
    read();
    const timer = setInterval(read, 300);
    return () => clearInterval(timer);
  }, []);

  return user;
}

export function StackHandler(_props: { fullPage?: boolean }) {
  const pathname = usePathname() ?? '';
  const signingOut = pathname.includes('sign-out');

  useEffect(() => {
    if (!signingOut) return;
    clearCookie();
    window.location.replace(safeReturnTo());
  }, [signingOut]);

  if (signingOut) {
    return (
      <main id="main" className="grid min-h-dvh place-items-center px-6">
        <p className="text-sm text-[var(--muted-foreground)]">Signing out</p>
      </main>
    );
  }

  return (
    <main id="main" className="grid min-h-dvh place-items-center px-6">
      <div className="w-full max-w-sm">
        <h1 className="text-xl font-medium">Sign in</h1>
        <p className="mt-2 text-sm text-[var(--muted-foreground)]">Choose a test account.</p>
        <div className="mt-6 flex flex-col gap-2">
          {Object.values(E2E_USERS).map((account) => (
            <button
              key={account.id}
              type="button"
              className="rounded-md border border-[var(--rule-strong)] px-3 py-2 text-left text-sm hover:bg-[var(--surface-2)]"
              onClick={() => {
                writeCookie(account.id);
                window.location.assign(safeReturnTo());
              }}
            >
              Sign in as {account.email}
            </button>
          ))}
        </div>
      </div>
    </main>
  );
}
