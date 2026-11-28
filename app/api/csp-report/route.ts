import { allowCspReport, CSP_REPORT_MAX_BYTES, parseCspReports } from '@/lib/csp-report'
import { reportError } from '@/lib/error-reporting'

function clientKey(request: Request): string {
  const forwarded = request.headers.get('x-forwarded-for')
  const first = forwarded?.split(',')[0]?.trim()
  return first || request.headers.get('x-real-ip')?.trim() || 'unknown'
}

/**
 * CSP violation reports. Browsers post these without a session, so the only
 * limits are body size and a per-process rate limit. Accepted reports are
 * logged through the same reporter as server errors.
 */
export async function POST(request: Request) {
  const declared = Number(request.headers.get('content-length') || 0)
  if (Number.isFinite(declared) && declared > CSP_REPORT_MAX_BYTES) {
    return new Response(null, { status: 413 })
  }
  const body = await request.text()
  if (body.length > CSP_REPORT_MAX_BYTES) return new Response(null, { status: 413 })
  if (!allowCspReport(clientKey(request))) return new Response(null, { status: 429 })

  const reports = parseCspReports(body)
  if (!reports) return new Response(null, { status: 400 })

  for (const report of reports) {
    await reportError(
      `CSP ${report.disposition}: ${report.directive} blocked ${report.blocked}`,
      { source: 'csp', path: report.documentPath || undefined },
    )
  }
  return new Response(null, { status: 204 })
}
