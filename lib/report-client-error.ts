export type ClientErrorBoundary = 'page' | 'global' | 'window' | 'rejection'

/** Send an error caught in the browser to the server. Best effort, never throws. */
export function reportClientError(error: Error & { digest?: string }, boundary: ClientErrorBoundary) {
  try {
    const body = JSON.stringify({
      message: (error.message || 'Unknown error').slice(0, 1_000),
      digest: error.digest,
      path: window.location.pathname.slice(0, 500),
      boundary,
    })
    if (navigator.sendBeacon?.('/api/client-error', new Blob([body], { type: 'application/json' }))) return
    void fetch('/api/client-error', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body, keepalive: true }).catch(() => undefined)
  } catch {
    // Reporting is best effort.
  }
}

/** Window errors and unhandled rejections that React error boundaries do not catch. */
export function installClientErrorReporting() {
  if (typeof window === 'undefined') return
  const target = window as Window & { __mafClientErrors?: boolean }
  if (target.__mafClientErrors) return
  target.__mafClientErrors = true

  window.addEventListener('error', (event) => {
    const error = event.error instanceof Error ? event.error : new Error(event.message || 'Unhandled error')
    reportClientError(error, 'window')
  })
  window.addEventListener('unhandledrejection', (event) => {
    const reason: unknown = event.reason
    const error = reason instanceof Error ? reason : new Error(typeof reason === 'string' ? reason : 'Unhandled rejection')
    reportClientError(error, 'rejection')
  })
}
