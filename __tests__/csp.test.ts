import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { contentSecurityPolicy, reportingEndpointsHeader } from '@/lib/csp'
import {
  allowCspReport,
  CSP_REPORT_MAX_BYTES,
  parseCspReports,
  resetCspReportLimiter,
} from '@/lib/csp-report'
import { PREVIEW_FRAME_CSP, previewShellHtml } from '@/lib/preview-frame'

const reportError = vi.hoisted(() => vi.fn(async () => undefined))
vi.mock('@/lib/error-reporting', () => ({ reportError }))

import { proxy } from '@/proxy'
import { POST } from '@/app/api/csp-report/route'
import { GET as previewFrame } from '@/app/preview/frame/route'

const nonce = 'abc+def/12='

function policy(overrides: Partial<Parameters<typeof contentSecurityPolicy>[0]> = {}) {
  return contentSecurityPolicy({
    nonce,
    editor: false,
    handler: false,
    dev: false,
    convexUrl: 'https://happy-otter-123.convex.cloud',
    https: false,
    ...overrides,
  })
}

function directive(header: string, name: string) {
  const found = header.split(';').map((part) => part.trim()).find((part) => part.startsWith(`${name} `) || part === name)
  return found ?? ''
}

describe('content security policy', () => {
  test('production pages use a nonce and strict-dynamic, and report violations', () => {
    const header = policy()
    const scripts = directive(header, 'script-src')
    expect(scripts).toContain(`'nonce-${nonce}'`)
    expect(scripts).toContain("'strict-dynamic'")
    expect(scripts).not.toContain("'unsafe-eval'")
    expect(scripts).not.toContain("'unsafe-inline'")
    expect(header).toContain('report-uri /api/csp-report')
    expect(header).toContain('report-to csp-endpoint')
    expect(reportingEndpointsHeader()).toBe('csp-endpoint="/api/csp-report"')
    expect(header).not.toContain('upgrade-insecure-requests')
    expect(header).toContain("style-src 'self' 'unsafe-inline'")
    expect(directive(header, 'img-src')).not.toContain('https:')
    expect(directive(header, 'frame-src')).toBe("frame-src 'self'")
    expect(directive(header, 'worker-src')).toBe("worker-src 'self'")
  })

  test('allows Stack Auth, Convex https, and the matching websocket', () => {
    const header = policy()
    const connect = directive(header, 'connect-src')
    expect(connect).toContain('https://api.stack-auth.com')
    expect(connect).toContain('https://r.stack-auth.com')
    expect(connect).toContain('https://*.stack-auth.com')
    expect(connect).toContain('https://happy-otter-123.convex.cloud')
    expect(connect).toContain('wss://happy-otter-123.convex.cloud')
    expect(connect).not.toContain('ws://happy-otter-123.convex.cloud')
  })

  test('uses ws when the Convex deployment is not https', () => {
    const connect = directive(policy({ convexUrl: 'http://127.0.0.1:3210' }), 'connect-src')
    expect(connect).toContain('http://127.0.0.1:3210')
    expect(connect).toContain('ws://127.0.0.1:3210')
  })

  test('ignores a malformed Convex URL', () => {
    expect(directive(policy({ convexUrl: 'not a url' }), 'connect-src')).not.toContain('not a url')
  })

  test('the editor keeps self for Monaco and can frame a Pages preview', () => {
    const header = policy({ editor: true })
    const scripts = directive(header, 'script-src')
    expect(scripts).toContain("'self'")
    expect(scripts).toContain(`'nonce-${nonce}'`)
    expect(scripts).not.toContain("'strict-dynamic'")
    expect(scripts).not.toContain("'unsafe-eval'")
    expect(scripts).not.toContain("'unsafe-inline'")
    expect(scripts).not.toContain('blob:')
    expect(directive(header, 'worker-src')).toBe("worker-src 'self' blob:")
    expect(directive(header, 'frame-src')).toBe("frame-src 'self' https://*.pages.dev")
  })

  test('Stack handler pages allow eval for SsrScript and the Stripe frame', () => {
    const header = policy({ handler: true })
    const scripts = directive(header, 'script-src')
    expect(scripts).toContain("'strict-dynamic'")
    expect(scripts).toContain("'unsafe-eval'")
    expect(scripts).not.toContain("'unsafe-inline'")
    expect(directive(header, 'frame-src')).toBe("frame-src 'self' https://js.stripe.com")
  })

  test('development adds eval, the analytics debug script, and the Stack dev tool frame', () => {
    const header = policy({ dev: true, https: true })
    expect(directive(header, 'script-src')).toContain("'unsafe-eval'")
    expect(directive(header, 'script-src')).toContain('https://va.vercel-scripts.com')
    expect(directive(header, 'frame-src')).toContain('https://app.stack-auth.com')
    expect(header).toContain('upgrade-insecure-requests')
  })
})

describe('proxy header mode', () => {
  const previousEnforce = process.env.CSP_ENFORCE

  afterEach(() => {
    if (previousEnforce === undefined) delete process.env.CSP_ENFORCE
    else process.env.CSP_ENFORCE = previousEnforce
  })

  test('report-only is the default and still carries the nonce for Next', () => {
    delete process.env.CSP_ENFORCE
    const response = proxy(new NextRequest('http://localhost:3000/projects'))
    const header = response.headers.get('Content-Security-Policy-Report-Only') ?? ''
    expect(response.headers.get('Content-Security-Policy')).toBeNull()
    expect(header).toMatch(/script-src 'self' 'nonce-[^']+' 'strict-dynamic'/)
    expect(response.headers.get('Reporting-Endpoints')).toBe(reportingEndpointsHeader())
    expect(header).toContain('https://test.convex.cloud')
    expect(directive(header, 'script-src')).not.toContain("'unsafe-eval'")
  })

  test('handler routes are the production exception for eval and Stripe', () => {
    delete process.env.CSP_ENFORCE
    const response = proxy(new NextRequest('http://localhost:3000/handler/sign-in'))
    const header = response.headers.get('Content-Security-Policy-Report-Only') ?? ''
    expect(directive(header, 'script-src')).toContain("'unsafe-eval'")
    expect(directive(header, 'script-src')).toContain("'strict-dynamic'")
    expect(directive(header, 'frame-src')).toContain('https://js.stripe.com')
  })

  test('CSP_ENFORCE=1 sends the blocking header, including on the editor', () => {
    process.env.CSP_ENFORCE = '1'
    const response = proxy(new NextRequest('https://factory.example/edit/demo'))
    const header = response.headers.get('Content-Security-Policy') ?? ''
    expect(response.headers.get('Content-Security-Policy-Report-Only')).toBeNull()
    expect(directive(header, 'script-src')).not.toContain("'strict-dynamic'")
    expect(header).toContain('https://*.pages.dev')
    expect(header).toContain('upgrade-insecure-requests')
  })
})

describe('CSP report endpoint', () => {
  beforeEach(() => {
    reportError.mockClear()
    resetCspReportLimiter()
  })

  test('parses a legacy report and drops the query string', () => {
    const reports = parseCspReports(JSON.stringify({
      'csp-report': {
        'document-uri': 'https://factory.example/edit/demo?token=secret',
        'violated-directive': 'script-src',
        'effective-directive': 'script-src-elem',
        'blocked-uri': 'https://cdn.example/app.js?session=secret',
        disposition: 'enforce',
        'script-sample': 'ignored',
        'original-policy': 'default-src self',
      },
    }))
    expect(reports).toEqual([
      {
        directive: 'script-src-elem',
        blocked: 'https://cdn.example/app.js',
        documentPath: '/edit/demo',
        disposition: 'enforce',
      },
    ])
  })

  test('parses a Reporting API batch and caps it', () => {
    const batch = Array.from({ length: 10 }, (_, index) => ({
      type: 'csp-violation',
      body: { effectiveDirective: 'connect-src', blockedURL: `https://evil.example/${index}`, documentURL: 'https://factory.example/', disposition: 'report' },
    }))
    const reports = parseCspReports(JSON.stringify(batch))
    expect(reports).toHaveLength(8)
    expect(reports?.[0]?.directive).toBe('connect-src')
  })

  test('rejects bodies that are not reports', () => {
    expect(parseCspReports('not-json')).toBeNull()
    expect(parseCspReports('{"hello":1}')).toBeNull()
    expect(parseCspReports('[]')).toBeNull()
  })

  test('allows thirty reports per key per window', () => {
    for (let i = 0; i < 30; i += 1) expect(allowCspReport('203.0.113.5', 1_000)).toBe(true)
    expect(allowCspReport('203.0.113.5', 1_000)).toBe(false)
    expect(allowCspReport('203.0.113.6', 1_000)).toBe(true)
    expect(allowCspReport('203.0.113.5', 1_000 + 60_000)).toBe(true)
  })

  test('logs a valid report and refuses oversized, invalid, and flooded posts', async () => {
    const ok = await POST(new Request('http://localhost/api/csp-report', {
      method: 'POST',
      headers: { 'content-type': 'application/csp-report', 'x-forwarded-for': '198.51.100.10, 10.0.0.1' },
      body: JSON.stringify({ 'csp-report': { 'effective-directive': 'img-src', 'blocked-uri': 'https://images.example/a.png?x=1', 'document-uri': 'https://factory.example/settings' } }),
    }))
    expect(ok.status).toBe(204)
    expect(reportError).toHaveBeenCalledWith(
      'CSP report: img-src blocked https://images.example/a.png',
      { source: 'csp', path: '/settings' },
    )

    const tooBig = await POST(new Request('http://localhost/api/csp-report', {
      method: 'POST',
      headers: { 'content-length': String(CSP_REPORT_MAX_BYTES + 1) },
      body: '{}',
    }))
    expect(tooBig.status).toBe(413)

    const invalid = await POST(new Request('http://localhost/api/csp-report', {
      method: 'POST',
      headers: { 'x-forwarded-for': '198.51.100.11' },
      body: '{"nope":true}',
    }))
    expect(invalid.status).toBe(400)

    const flooded = new Request('http://localhost/api/csp-report', {
      method: 'POST',
      headers: { 'x-forwarded-for': '198.51.100.11' },
      body: '{"nope":true}',
    })
    let status = 400
    for (let i = 0; i < 40; i += 1) {
      status = (await POST(flooded.clone())).status
    }
    expect(status).toBe(429)
    expect(reportError).toHaveBeenCalledTimes(1)
  })
})

describe('preview frame', () => {
  test('is framable by this origin and will not write HTML on the app origin', async () => {
    const response = previewFrame()
    expect(response.headers.get('Content-Security-Policy')).toBe(PREVIEW_FRAME_CSP)
    expect(response.headers.get('Content-Security-Policy')).not.toContain('sandbox')
    expect(response.headers.get('X-Robots-Tag')).toContain('noindex')
    const html = await response.text()
    expect(html).toBe(previewShellHtml)
    expect(html).toContain("window.origin !== 'null'")
    expect(html).toContain('preview-shell-ready')
    expect(html).not.toContain('allow-same-origin')
  })
})
