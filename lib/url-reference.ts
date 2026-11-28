/** Stored on project.description when user sets a reference URL at project creation. */
export function isHttpUrl(value: string | undefined): value is string {
  if (!value?.trim()) return false;
  try {
    const u = new URL(value.trim().startsWith('http') ? value.trim() : `https://${value.trim()}`);
    return u.protocol === 'http:' || u.protocol === 'https:';
  } catch {
    return false;
  }
}

export function normalizeReferenceUrl(raw: string): string {
  const trimmed = raw.trim();
  return /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
}

function privateIpv4(a: number, b: number): boolean {
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  return false;
}

/** Literal private, loopback, and link-local hosts. Hostnames are not resolved. */
export function isBlockedReferenceHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host === 'metadata.google.internal' ||
    host === 'metadata.google.com'
  ) {
    return true;
  }

  const mapped = host.match(/^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/);
  const mappedHost = mapped?.[1];
  if (mappedHost) return isBlockedReferenceHost(mappedHost);

  if (host.includes(':')) {
    return host === '::1' || host === '::' || host.startsWith('fe80:') || host.startsWith('fc') || host.startsWith('fd') || host.startsWith('ff');
  }

  if (!/^[\d.]+$/.test(host)) return false;
  const parts = host.split('.').map((part) => Number(part));
  if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) return true;
  const a = parts[0];
  const b = parts[1];
  if (a === undefined || b === undefined) return true;
  return privateIpv4(a, b);
}

/**
 * A reference URL we are willing to hand to a fetcher.
 * Returns null for non-http(s) URLs, credentialed URLs, and private or link-local hosts.
 * Does not resolve DNS: a public name that points at a private address is not detected here.
 */
export function publicReferenceUrl(raw: string): string | null {
  let url: URL;
  try {
    url = new URL(normalizeReferenceUrl(raw));
  } catch {
    return null;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
  if (url.username || url.password) return null;
  if (isBlockedReferenceHost(url.hostname)) return null;
  return url.toString();
}