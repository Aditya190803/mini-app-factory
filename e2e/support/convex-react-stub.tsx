'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { getFunctionName } from 'convex/server';

/**
 * Replaces `convex/react` in the dev e2e server. Queries poll the in-process
 * backend through the same-origin bridge so the browser and the Next server
 * share one store. This file is not aliased into production builds.
 */

const POLL_MS = 400;

type FnRef = Parameters<typeof getFunctionName>[0];

async function callConvex(kind: 'query' | 'mutation' | 'action', name: string, args: unknown): Promise<unknown> {
  const response = await fetch('/api/e2e/convex', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ kind, name, args: args ?? {} }),
  });
  const body = (await response.json().catch(() => ({}))) as { value?: unknown; error?: unknown };
  if (!response.ok) {
    throw new Error(typeof body.error === 'string' ? body.error : 'E2E Convex call failed');
  }
  return body.value;
}

export function useQuery(ref: FnRef, args?: 'skip' | Record<string, unknown>) {
  const name = getFunctionName(ref);
  const skipped = args === 'skip';
  const argsKey = skipped ? 'skip' : JSON.stringify(args ?? {});
  const [value, setValue] = useState<unknown>(undefined);
  const [error, setError] = useState<Error | null>(null);
  const argsRef = useRef(args);
  argsRef.current = args;

  useEffect(() => {
    if (skipped) return;
    let cancelled = false;
    const tick = () => {
      void callConvex('query', name, argsRef.current === 'skip' ? {} : (argsRef.current ?? {}))
        .then((next) => {
          if (cancelled) return;
          setError(null);
          setValue((current: unknown) => (JSON.stringify(current) === JSON.stringify(next) ? current : next));
        })
        .catch((cause: unknown) => {
          if (cancelled) return;
          setError(cause instanceof Error ? cause : new Error('E2E Convex query failed'));
        });
    };
    tick();
    const timer = setInterval(tick, POLL_MS);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [argsKey, name, skipped]);

  if (error) throw error;
  return skipped ? undefined : value;
}

export function useMutation(ref: FnRef) {
  const name = getFunctionName(ref);
  return useCallback(
    (args?: Record<string, unknown>) => callConvex('mutation', name, args ?? {}),
    [name],
  );
}

export function useConvex() {
  return {
    query: (ref: FnRef, args?: Record<string, unknown>) => callConvex('query', getFunctionName(ref), args ?? {}),
  };
}

export class ConvexReactClient {
  constructor(_url: string, _options?: unknown) {}
}

export function ConvexProviderWithAuth({ children }: { children: ReactNode; client?: unknown; useAuth?: unknown }) {
  return children;
}
