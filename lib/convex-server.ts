import 'server-only';
import { cache } from 'react';
import { ConvexHttpClient } from 'convex/browser';
import { stackServerApp } from '@/stack/server';

const CONVEX_URL = process.env.NEXT_PUBLIC_CONVEX_URL!;

/**
 * A Convex client carrying the current request's Stack Auth identity.
 *
 * Convex functions derive `userId` from `ctx.auth.getUserIdentity()` rather than from an argument,
 * so any server-side call that touches per-user data has to present the user's token. Server
 * helpers previously shared one unauthenticated module-level client, which is why every Convex
 * function had to trust a caller-supplied `userId`.
 *
 * React `cache()` keeps one client for the current server request, so a route that reads the
 * project and then its files does not mint a new client (or re-fetch the access token) per call.
 * The cache is request-scoped: concurrent requests still get distinct clients and cannot see each
 * other's identity. Outside a server request the cache is a pass-through.
 *
 * Throws when there is no signed-in user — callers that legitimately serve anonymous traffic
 * should use `getPublicConvexClient` instead, so the distinction stays visible at the call site.
 */
export const getAuthedConvexClient = cache(async function getAuthedConvexClient(): Promise<ConvexHttpClient> {
  const user = await stackServerApp.getUser();
  if (!user) {
    throw new Error('Convex call requires an authenticated user');
  }

  const token = await user.getAccessToken();
  if (!token) {
    throw new Error('Could not obtain a Stack Auth access token for the current user');
  }

  const client = new ConvexHttpClient(CONVEX_URL);
  client.setAuth(token);
  return client;
});

/**
 * An unauthenticated Convex client, for the genuinely public paths — serving a published site at
 * `/results/*`. Only functions that are safe to expose anonymously may be called with this.
 */
export function getPublicConvexClient(): ConvexHttpClient {
  return new ConvexHttpClient(CONVEX_URL);
}
