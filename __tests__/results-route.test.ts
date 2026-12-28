import { beforeEach, describe, expect, test, vi } from 'vitest';
import { NextRequest } from 'next/server';

vi.mock('server-only', () => ({}));
vi.mock('@/lib/projects', () => ({
  getPublishedPageBundle: vi.fn(),
}));

const { getPublishedPageBundle } = await import('@/lib/projects');

const project = {
  name: 'demo',
  html: '<h1>Legacy</h1>',
  favicon: '★',
  globalSeo: { siteName: 'Demo', description: 'A published site' },
  filesVersion: 4,
  updatedAt: 9,
};

function bundle(file: { path: string; content: string; language: string; fileType: string } | null, files = file ? [file] : []) {
  return { ...project, file, files };
}

function get(path: string[] | undefined, headers?: Record<string, string>) {
  return import('@/app/results/[projectName]/[[...path]]/route').then(({ GET }) => GET(
    new NextRequest('https://factory.example/results/demo', { headers }),
    { params: Promise.resolve({ projectName: 'demo', path }) },
  ));
}

beforeEach(() => {
  vi.clearAllMocks();
  (getPublishedPageBundle as ReturnType<typeof vi.fn>).mockResolvedValue(bundle(
    { path: 'index.html', content: '<h1>Hello</h1>', language: 'html', fileType: 'page' },
  ));
});

describe('GET /results published content', () => {
  test('hides unpublished projects and missing files', async () => {
    (getPublishedPageBundle as ReturnType<typeof vi.fn>).mockResolvedValueOnce(null);
    expect((await get(undefined)).status).toBe(404);

    (getPublishedPageBundle as ReturnType<typeof vi.fn>).mockResolvedValueOnce(bundle(null, []));
    expect((await get(['missing.css'])).status).toBe(404);
  });

  test('serves html inside the sandbox and keeps css and js as their own types', async () => {
    (getPublishedPageBundle as ReturnType<typeof vi.fn>).mockImplementation(async (_name: string, path: string) => {
      if (path === 'index.html') return bundle({ path, content: '<h1>Hello</h1>', language: 'html', fileType: 'page' });
      if (path === 'styles.css') return bundle({ path, content: 'body{}', language: 'css', fileType: 'style' });
      if (path === 'app.js') return bundle({ path, content: 'console.log(1)', language: 'javascript', fileType: 'script' });
      if (path === 'docs') return bundle({ path: 'docs/index.html', content: '<p>Docs</p>', language: 'html', fileType: 'page' });
      return bundle(null, []);
    });

    const html = await get(undefined);
    expect(html.headers.get('content-security-policy')).toContain("sandbox");
    expect(html.headers.get('content-security-policy')).toContain("frame-ancestors 'self'");
    expect(html.headers.get('x-content-type-options')).toBe('nosniff');
    expect(html.headers.get('cache-control')).toContain('max-age=60');
    expect(html.headers.get('etag')).toBe('"4-9"');
    const page = await html.text();
    expect(page).toContain('<h1>Hello</h1>');
    expect(page).toContain('<base href="/results/demo/">');
    expect(page).toContain('Demo');

    const css = await get(['styles.css']);
    expect(css.headers.get('content-type')).toContain('text/css');
    expect(await css.text()).toBe('body{}');

    const js = await get(['app.js']);
    expect(js.headers.get('content-type')).toContain('javascript');

    expect(await (await get(['docs'])).text()).toContain('Docs');

    const cached = await get(undefined, { 'if-none-match': '"4-9"' });
    expect(cached.status).toBe(304);
    expect(cached.headers.get('content-security-policy')).toContain('sandbox');
    expect(await cached.text()).toBe('');
  });

  test('falls back to the legacy html field when the root file is missing', async () => {
    (getPublishedPageBundle as ReturnType<typeof vi.fn>).mockResolvedValue(bundle(null, []));
    const response = await get(undefined);
    expect(response.status).toBe(200);
    expect(await response.text()).toContain('Legacy');
    expect(response.headers.get('content-security-policy')).toContain('sandbox');
    expect(response.headers.get('etag')).toBe('"4-9"');
  });
});
