/**
 * Content Security Policy for the app's own pages.
 *
 * The same policy string is sent either as Content-Security-Policy or as
 * Content-Security-Policy-Report-Only (see proxy.ts). Next.js reads the nonce
 * from either header and stamps it on its own scripts, which only works when
 * the page is rendered for that request.
 *
 * Hosts were taken from what the browser actually loads:
 * - Next.js, next/font, and Monaco (`public/monaco`, copied by scripts/copy-monaco.mjs) are same-origin.
 * - Stack Auth's client calls `https://api.stack-auth.com` and posts analytics to
 *   `https://r.stack-auth.com`. It also fetches `/api/v1/internal/backend-urls` and
 *   may then call other `*.stack-auth.com` hosts.
 * - Convex uses the deployment origin over https and the same host over ws/wss.
 * - `@vercel/analytics` injects `/_vercel/insights/script.js` in production (same origin)
 *   and `https://va.vercel-scripts.com/v1/script.debug.js` in development. Beacons
 *   go to `/_vercel/insights/*` on this origin.
 * - GitHub, Cloudflare, and Netlify OAuth are top-level navigations, which CSP does
 *   not govern. The live Cloudflare preview iframe is a `*.pages.dev` URL.
 * - `/handler` is Stack Auth. Its `SsrScript` rehydrates with `(0, eval)`, and the
 *   payments panel's Stripe.js frames `https://js.stripe.com`. Other pages do not.
 * - The editor preview is not srcdoc. A srcdoc frame would inherit this policy and
 *   the generated app's inline scripts would need 'unsafe-inline' on the editor
 *   itself. `/preview/frame` is a separate document; the iframe sandbox attribute
 *   gives it an opaque origin.
 */

export const CSP_REPORT_PATH = '/api/csp-report'
export const CSP_REPORT_GROUP = 'csp-endpoint'

/** Reporting API endpoint map. `report-to` in the policy names this group. */
export function reportingEndpointsHeader(): string {
  return `${CSP_REPORT_GROUP}="${CSP_REPORT_PATH}"`
}

export type ContentSecurityPolicyOptions = {
  nonce: string
  /** `/edit/*` loads Monaco and frames the Cloudflare preview. */
  editor: boolean
  /** `/handler/*` is Stack Auth: SsrScript evals, and Stripe.js frames js.stripe.com. */
  handler: boolean
  /** React's dev overlay uses eval. Production pages outside `/handler` must not. */
  dev: boolean
  convexUrl: string | undefined
  /** `upgrade-insecure-requests` breaks the http dev and e2e servers. */
  https: boolean
}

function connectSources(convexUrl: string | undefined): string[] {
  const sources = [
    "'self'",
    'https://api.stack-auth.com',
    'https://r.stack-auth.com',
    'https://*.stack-auth.com',
  ]
  if (!convexUrl) return sources
  try {
    const url = new URL(convexUrl)
    sources.push(url.origin)
    sources.push(`${url.protocol === 'https:' ? 'wss:' : 'ws:'}//${url.host}`)
  } catch {
    // A malformed URL fails elsewhere, loudly.
  }
  return sources
}

function scriptSources(options: ContentSecurityPolicyOptions): string[] {
  // Nonce presence makes browsers ignore 'unsafe-inline'. Do not add it back:
  // it would not run Next's scripts and it would not tighten anything.
  const sources = ["'self'", `'nonce-${options.nonce}'`]
  // Monaco's loader (public/monaco/vs/loader.js) probes `new Function`. When CSP
  // blocks that, it catches the error and loads editor scripts with <script src>
  // and workers with importScripts(), both same-origin. 'strict-dynamic' makes
  // browsers ignore 'self', so those fallbacks would be blocked. The editor
  // therefore keeps 'self' and does not set 'strict-dynamic' or 'unsafe-eval'.
  // A browser probe of editor.main under this policy created an editor with no
  // eval violation. Do not add 'unsafe-eval' here.
  if (!options.editor) sources.push("'strict-dynamic'")
  // Stack's SsrScript (ssr-layout-effect.js) runs `(0, eval)(props.script)` in
  // useLayoutEffect so the handler's inline script matches hydration. That is
  // the only production page that needs 'unsafe-eval'.
  if (options.dev || options.handler) sources.push("'unsafe-eval'")
  if (options.dev) sources.push('https://va.vercel-scripts.com')
  return sources
}

export function contentSecurityPolicy(options: ContentSecurityPolicyOptions): string {
  const frames = ["'self'"]
  if (options.editor) frames.push('https://*.pages.dev')
  // @stripe/stripe-js, pulled in by Stack's payments panel, inserts an iframe
  // on https://js.stripe.com as soon as the handler bundle calls loadStripe.
  if (options.handler) frames.push('https://js.stripe.com')
  // Stack's localhost dev tool frames the dashboard. It does not mount in production.
  if (options.dev) frames.push('https://app.stack-auth.com')

  const directives = [
    "default-src 'self'",
    `script-src ${scriptSources(options).join(' ')}`,
    // Style attributes cannot carry a nonce. A nonce in style-src would also
    // disable 'unsafe-inline' (CSP3). Monaco injects <style> for its theme,
    // and the Stack theme marker is a style element created at runtime.
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self' data:",
    `connect-src ${connectSources(options.convexUrl).join(' ')}`,
    // Blob workers are how Monaco starts editor.worker / ts.worker. Other pages
    // have no workers.
    options.editor ? "worker-src 'self' blob:" : "worker-src 'self'",
    `frame-src ${frames.join(' ')}`,
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self' https://api.stack-auth.com https://*.stack-auth.com",
    "frame-ancestors 'self'",
    `report-uri ${CSP_REPORT_PATH}`,
    `report-to ${CSP_REPORT_GROUP}`,
  ]
  if (options.https) directives.push('upgrade-insecure-requests')
  return directives.join('; ')
}
