/**
 * Parse and throttle CSP violation reports.
 *
 * Browsers send either the legacy report-uri body (`application/csp-report`)
 * or a Reporting API array (`application/reports+json`). The route logs a
 * short line through the existing error reporter. The original policy and
 * script samples are dropped: the policy is already known, and a sample can
 * contain page text.
 *
 * The counter is per process. It exists to keep a broken page, or someone
 * posting at this URL, from filling the logs. It is not an authorization check.
 */

export const CSP_REPORT_MAX_BYTES = 16_384
const MAX_REPORTS = 8
const WINDOW_MS = 60_000
const MAX_PER_WINDOW = 30
const MAX_KEYS = 2_000

export type CspViolation = {
  directive: string
  blocked: string
  documentPath: string
  disposition: 'enforce' | 'report'
}

type Bucket = { count: number; reset: number }

const hits = new Map<string, Bucket>()

export function resetCspReportLimiter(): void {
  hits.clear()
}

/** Returns false when this key is over the window and the report should be dropped. */
export function allowCspReport(key: string, now = Date.now()): boolean {
  const id = key.slice(0, 64) || 'unknown'
  const current = hits.get(id)
  if (!current || current.reset <= now) {
    if (hits.size >= MAX_KEYS) hits.clear()
    hits.set(id, { count: 1, reset: now + WINDOW_MS })
    return true
  }
  if (current.count >= MAX_PER_WINDOW) return false
  current.count += 1
  return true
}

function oneLine(value: unknown, max: number): string {
  if (typeof value !== 'string') return ''
  return value.replace(/[\r\n\t]/g, ' ').trim().slice(0, max)
}

/** Drop query strings. A blocked URL can carry a token. */
function clipUrl(value: unknown): string {
  const raw = oneLine(value, 500)
  if (!raw) return 'inline'
  try {
    const url = new URL(raw)
    return `${url.origin}${url.pathname}`.slice(0, 300)
  } catch {
    return raw.split('?')[0]!.slice(0, 300)
  }
}

function documentPath(value: unknown): string {
  const raw = oneLine(value, 500)
  if (!raw) return ''
  try {
    return new URL(raw).pathname.slice(0, 200)
  } catch {
    return raw.split('?')[0]!.slice(0, 200)
  }
}

function violation(raw: Record<string, unknown>): CspViolation {
  const directive = oneLine(
    raw['effective-directive'] ?? raw.effectiveDirective ?? raw['violated-directive'] ?? raw.violatedDirective,
    80,
  ) || 'unknown'
  const disposition = oneLine(raw.disposition, 20) === 'enforce' ? 'enforce' : 'report'
  return {
    directive,
    blocked: clipUrl(raw['blocked-uri'] ?? raw.blockedURL ?? raw.blockedUri),
    documentPath: documentPath(raw['document-uri'] ?? raw.documentURL ?? raw.documentUri),
    disposition,
  }
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  return value as Record<string, unknown>
}

/** `null` when the body is not a CSP report. An empty list is not a report either. */
export function parseCspReports(body: string): CspViolation[] | null {
  let parsed: unknown
  try {
    parsed = JSON.parse(body)
  } catch {
    return null
  }

  if (Array.isArray(parsed)) {
    const reports: CspViolation[] = []
    for (const item of parsed.slice(0, MAX_REPORTS)) {
      const record = asRecord(item)
      const reportBody = record ? asRecord(record.body) : null
      if (reportBody) reports.push(violation(reportBody))
    }
    return reports.length > 0 ? reports : null
  }

  const record = asRecord(parsed)
  const legacy = record ? asRecord(record['csp-report']) : null
  if (!legacy) return null
  return [violation(legacy)]
}
