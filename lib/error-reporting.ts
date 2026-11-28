import 'server-only';

/**
 * Server-side error reporting.
 *
 * Errors used to go only to console.error, and many catch blocks swallowed them, so production
 * failures were invisible. Everything now goes through here: one structured log line (searchable
 * in the host's logs) and, when ERROR_REPORT_WEBHOOK_URL is set, a POST to that webhook. The
 * payload is `{ text }`, which Slack, Discord (via /slack) and most chat webhooks accept. Swap the
 * transport for Sentry or similar by changing `send` alone.
 */

export type ErrorContext = {
  /** Where it happened, e.g. "generate", "deploy", "request". */
  source: string;
  requestId?: string;
  path?: string;
  digest?: string;
  [key: string]: unknown;
};

const recent = new Map<string, number>();
const DEDUPE_MS = 60_000;

/** Strip credentials that upstream errors and stacks sometimes echo. */
export function redactSecrets(value: string): string {
  return value
    .replace(/bearer\s+[a-z0-9._\-+/=]{8,}/gi, 'Bearer [redacted]')
    .replace(/\b(?:sk|rk|ghp|gho|ghu|github_pat|xox[baprs])-[A-Za-z0-9_-]{8,}/g, '[redacted]')
    .replace(/\bmaf[12]\.[A-Za-z0-9_-]{8,}/g, '[redacted]')
    .replace(/\b(access_token|refresh_token|client_secret|api_key)(["']?\s*[:=]\s*["']?)[^\s&"',}]+/gi, '$1$2[redacted]');
}

function describe(error: unknown) {
  if (error instanceof Error) {
    return { message: redactSecrets(error.message), stack: error.stack ? redactSecrets(error.stack) : undefined, name: error.name };
  }
  return { message: redactSecrets(typeof error === 'string' ? error : JSON.stringify(error)) };
}

async function send(text: string) {
  const url = process.env.ERROR_REPORT_WEBHOOK_URL?.trim();
  if (!url) return;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 3_000);
  try {
    await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: text.slice(0, 3_500) }),
      signal: controller.signal,
    });
  } catch {
    // Reporting must never throw into the code that is already handling an error.
  } finally {
    clearTimeout(timer);
  }
}

export async function reportError(error: unknown, context: ErrorContext): Promise<void> {
  const details = describe(error);
  console.error(JSON.stringify({ level: 'error', at: new Date().toISOString(), ...context, ...details }));

  // The same failure repeating (a provider outage, say) should not flood the channel.
  const key = `${context.source}:${details.message}`;
  const now = Date.now();
  if ((recent.get(key) ?? 0) > now - DEDUPE_MS) return;
  recent.set(key, now);
  if (recent.size > 500) recent.clear();

  const where = [context.source, context.path, context.requestId && `request ${context.requestId}`, context.digest && `digest ${context.digest}`]
    .filter(Boolean)
    .join(' · ');
  await send(`Mini App Factory error (${where}): ${details.message}`);
}
