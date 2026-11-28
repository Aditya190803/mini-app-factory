import { beforeEach, describe, expect, test, vi } from 'vitest';
import { NextRequest } from 'next/server';

vi.mock('server-only', () => ({}));
vi.mock('@/lib/projects', () => ({
  getPublishedProject: vi.fn(),
  getPublishedFile: vi.fn(),
  getPublishedFiles: vi.fn(async () => []),
}));

const { getPublishedProject, getPublishedFile, getPublishedFiles } = await import('@/lib/projects');

const project = {
  name: 'demo',
  isPublished: true,
  html: '<h1>Legacy</h1>',
  favicon: '★',
  globalSeo: { siteName: 'Demo', description: 'A published site' },
};

function get(path: string[] | undefined) {
  return import('@/app/results/[projectName]/[[...path]]/route').then(({ GET }) => GET(
    new NextRequest('https://factory.example/results/demo'),
    { params: Promise.resolve({ projectName: 'demo', path }) },
  ));
}

beforeEach(() => {
  vi.clearAllMocks();
  (getPublishedProject as ReturnType<typeof vi.fn>).mockResolvedValue(project);
  (getPublishedFiles as ReturnType<typeof vi.fn>).mockResolvedValue([
    { path: 'index.html', content: '<h1>Hello</h1>', language: 'html', fileType: 'page' },
  ]);
});

describe('GET /results published content', () => {
  test('hides unpublished projects and missing files', async () => {
    (getPublishedProject as ReturnType<typeof vi.fn>).mockResolvedValueOnce(null);
    expect((await get(undefined)).status).toBe(404);
    (getPublishedProject as ReturnType<typeof vi.fn>).mockResolvedValueOnce({ ...project, isPublished: false });
    expect((await get(undefined)).status).toBe(404);

    (getPublishedFile as ReturnType<typeof vi.fn>).mockResolvedValue(null);
    expect((await get(['missing.css'])).status).toBe(404);
  });

  test('serves html inside the sandbox and keeps css and js as their own types', async () => {
    (getPublishedFile as ReturnType<typeof vi.fn>).mockImplementation(async (_name: string, path: string) => {
      if (path === 'index.html') return { path, content: '<h1>Hello</h1>', language: 'html', fileType: 'page' };
      if (path === 'styles.css') return { path, content: 'body{}', language: 'css', fileType: 'style' };
      if (path === 'app.js') return { path, content: 'console.log(1)', language: 'javascript', fileType: 'script' };
      if (path === 'docs/index.html') return { path, content: '<p>Docs</p>', language: 'html', fileType: 'page' };
      return null;
    });

    const html = await get(undefined);
    expect(html.headers.get('content-security-policy')).toContain("sandbox");
    expect(html.headers.get('content-security-policy')).toContain("frame-ancestors 'self'");
    expect(html.headers.get('x-content-type-options')).toBe('nosniff');
    const page = await html.text();
    expect(page).toContain('<h1>Hello</h1>');
    expect(page).toContain('<base href="/results/demo/">');
    expect(page).toContain('Demo');

    const css = await get(['styles.css']);
    expect(css.headers.get('content-type')).toContain('text/css');
    expect(await css.text()).toBe('body{}');

    const js = await get(['app.js']);
    expect(js.headers.get('content-type')).toContain('javascript');

    (getPublishedFiles as ReturnType<typeof vi.fn>).mockResolvedValueOnce([
      { path: 'docs/index.html', content: '<p>Docs</p>', language: 'html', fileType: 'page' },
    ]);
    expect(await (await get(['docs'])).text()).toContain('Docs');
  });

  test('falls back to the legacy html field when the root file is missing', async () => {
    (getPublishedFile as ReturnType<typeof vi.fn>).mockResolvedValue(null);
    const response = await get(undefined);
    expect(response.status).toBe(200);
    expect(await response.text()).toContain('Legacy');
    expect(response.headers.get('content-security-policy')).toContain('sandbox');
  });
});
