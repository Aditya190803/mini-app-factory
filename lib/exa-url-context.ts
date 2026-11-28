import 'server-only';

import { publicReferenceUrl } from '@/lib/url-reference';

/** Max text from Exa passed into generation prompts. */
const EXA_TEXT_MAX_CHARS = 12_000;

export type ExaUrlContext = {
  url: string;
  title?: string;
  text: string;
  summary?: string;
  favicon?: string;
  image?: string;
};

type ExaContentsResult = {
  title?: string;
  url?: string;
  text?: string;
  summary?: string;
  favicon?: string;
  image?: string;
};

type ExaContentsResponse = {
  results?: ExaContentsResult[];
  statuses?: Array<{ id: string; status: string; error?: string }>;
};

function truncate(text: string, max: number): string {
  if (text.length <= max) return text;
  return `${text.slice(0, max)}\n\n[truncated]`;
}

export function formatExaContextForPrompt(ctx: ExaUrlContext): string {
  const parts = [
    '## Reference site (from URL — use for layout, tone, and content structure; do not copy verbatim)',
    `URL: ${ctx.url}`,
  ];
  if (ctx.title) parts.push(`Title: ${ctx.title}`);
  if (ctx.image) parts.push(`OG / hero image: ${ctx.image}`);
  if (ctx.favicon) parts.push(`Favicon: ${ctx.favicon}`);
  if (ctx.summary) parts.push(`Summary:\n${ctx.summary}`);
  parts.push(`Page content:\n${ctx.text}`);
  return parts.join('\n\n');
}

/** Fetch LLM-ready page context from Exa Contents API. */
export async function fetchExaUrlContext(rawUrl: string, apiKey: string): Promise<ExaUrlContext> {
  const url = publicReferenceUrl(rawUrl);
  if (!url) {
    throw new Error('Reference URL must be a public http(s) address');
  }

  const res = await fetch('https://api.exa.ai/contents', {
    method: 'POST',
    headers: {
      'x-api-key': apiKey,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      urls: [url],
      text: { maxCharacters: EXA_TEXT_MAX_CHARS, includeHtmlTags: false },
      summary: { query: 'Site purpose, audience, visual tone, and main sections' },
      livecrawl: 'fallback',
    }),
    signal: AbortSignal.timeout(10_000),
  });

  if (!res.ok) {
    // The body can echo the request, including the API key. Keep it off the error.
    throw new Error(`Exa API error (${res.status})`);
  }

  const data = (await res.json()) as ExaContentsResponse;
  const failed = data.statuses?.find((s) => s.status !== 'success');
  const row = data.results?.[0];

  if (!row?.text && failed) {
    throw new Error(failed.error || `Exa could not fetch ${url}`);
  }
  if (!row?.text) {
    throw new Error('No text content returned for URL');
  }

  return {
    url: row.url || url,
    title: row.title,
    text: truncate(row.text, EXA_TEXT_MAX_CHARS),
    summary: row.summary,
    favicon: row.favicon,
    image: row.image,
  };
}