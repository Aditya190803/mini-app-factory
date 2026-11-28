import { NextResponse, type NextRequest } from 'next/server'
import { contentSecurityPolicy, reportingEndpointsHeader } from '@/lib/csp'

/**
 * Attaches the page CSP and a fresh nonce.
 *
 * The policy is Content-Security-Policy-Report-Only unless CSP_ENFORCE=1.
 * The request header (either name) is what Next.js reads to stamp the nonce
 * on framework scripts. The response header is what the browser enforces or
 * reports. next.config.mjs also sends `frame-ancestors 'self'` as an enforced
 * policy on app pages, including when this header is still report-only.
 */
function cspHeaderName(): 'Content-Security-Policy' | 'Content-Security-Policy-Report-Only' {
  return process.env.CSP_ENFORCE === '1' ? 'Content-Security-Policy' : 'Content-Security-Policy-Report-Only'
}

export function proxy(request: NextRequest) {
  const nonce = Buffer.from(crypto.randomUUID()).toString('base64')
  const value = contentSecurityPolicy({
    nonce,
    editor: request.nextUrl.pathname.startsWith('/edit/'),
    handler: request.nextUrl.pathname.startsWith('/handler'),
    dev: process.env.NODE_ENV === 'development',
    convexUrl: process.env.NEXT_PUBLIC_CONVEX_URL,
    https: request.nextUrl.protocol === 'https:',
  })
  const header = cspHeaderName()

  const requestHeaders = new Headers(request.headers)
  requestHeaders.set('x-nonce', nonce)
  requestHeaders.set(header, value)

  const response = NextResponse.next({ request: { headers: requestHeaders } })
  response.headers.set(header, value)
  response.headers.set('Reporting-Endpoints', reportingEndpointsHeader())
  return response
}

export const config = {
  matcher: [
    {
      // Pages only: not API routes, static assets, Monaco, or the user-content routes.
      // /preview/frame is the editor preview document and sends its own header.
      source: '/((?!api/|_next/static|_next/image|monaco/|results/|preview/|favicon.ico|robots.txt|sitemap.xml).*)',
      missing: [
        { type: 'header', key: 'next-router-prefetch' },
        { type: 'header', key: 'purpose', value: 'prefetch' },
      ],
    },
  ],
}
