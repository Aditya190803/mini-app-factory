import type { ReactNode } from 'react';

/**
 * Server component on purpose. The root layout passes the Stack client app
 * instance as a prop; a client `StackProvider` would try to serialize that
 * class across the boundary and fail the render.
 */
export function StackProvider({ children }: { children: ReactNode; app?: unknown }) {
  return children;
}
