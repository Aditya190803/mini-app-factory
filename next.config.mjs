/**
 * Dev-only module aliases for authenticated Playwright.
 * Off for `next build` / `next start` and whenever NODE_ENV is production,
 * so a production build keeps the real Stack and Convex clients.
 *
 * Paths stay project-relative. Turbopack on Windows rejects absolute aliases
 * ("windows imports are not implemented yet").
 */
const e2eAuth =
  process.env.MAF_E2E_AUTH === '1' &&
  process.env.NODE_ENV !== 'production' &&
  !process.argv.includes('build') &&
  !process.argv.includes('start');

function e2eModule(file) {
  return `./e2e/support/${file}`;
}

/** @type {import('next').NextConfig} */
const nextConfig = {
  experimental: {
    agentUpgrade: "security",
  },
  // `typescript.ignoreBuildErrors` used to be set here, which meant a type
  // error shipped instead of failing the build. The tree typechecks clean, so
  // the escape hatch is gone: if `bun run typecheck` passes, so does the build,
  // and if it does not, neither does the build.
  images: {
    unoptimized: true,
  },
  poweredByHeader: false,
  async headers() {
    return [
      {
        // The app's own pages. /results and /preview serve generated sites and
        // set their own sandboxing headers (lib/user-content-headers.ts), which
        // these must not override.
        source: '/:path((?!results/|preview/).*)',
        headers: [
          { key: 'Strict-Transport-Security', value: 'max-age=63072000; includeSubDomains' },
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
          // Framing is enforced here for every response, API routes included. The full
          // script policy (with per-request nonces) is set by proxy.ts.
          { key: 'Content-Security-Policy', value: "frame-ancestors 'self'" },
          { key: 'X-Frame-Options', value: 'SAMEORIGIN' },
          { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=(), payment=(), usb=()' },
        ],
      },
    ]
  },
  ...(e2eAuth
    ? {
        turbopack: {
          resolveAlias: {
            // One alias per entry. A single replacement for `@stackframe/stack`
            // pulled the server cookie reader into the client bundle.
            '@/stack/user': e2eModule('stack-client-stub.tsx'),
            '@/stack/provider': e2eModule('stack-provider-stub.tsx'),
            '@/stack/handler': e2eModule('stack-client-stub.tsx'),
            '@/stack/client-app': e2eModule('stack-app-stub.ts'),
            '@/stack/server-app': e2eModule('stack-server-stub.ts'),
            'convex/react': e2eModule('convex-react-stub.tsx'),
            'convex/browser': e2eModule('convex-browser-stub.ts'),
          },
        },
      }
    : {}),
  async redirects() {
    return [
      // The project list is called Projects everywhere in the interface, so the
      // route says so too. This keeps bookmarks and already-sent links working.
      { source: '/dashboard', destination: '/projects', permanent: true },
    ]
  },
}

export default nextConfig
