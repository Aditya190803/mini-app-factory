import { beforeEach, describe, expect, test, vi } from 'vitest';

const authed = vi.hoisted(() => ({ query: vi.fn(), mutation: vi.fn() }));
const pub = vi.hoisted(() => ({ query: vi.fn() }));

vi.mock('@/lib/convex-server', () => ({
  getAuthedConvexClient: vi.fn(async () => authed),
  getPublicConvexClient: vi.fn(() => pub),
}));

import {
  createProjectVersion,
  getFile,
  getFiles,
  getFilesSnapshot,
  getProject,
  getProjectCloudflareEnvVars,
  getPublishedFile,
  getPublishedFiles,
  getPublishedProject,
  getUserProjects,
  projectExists,
  reserveProjectName,
  saveFiles,
  saveProject,
  updateCloudflareProjectConfig,
} from '@/lib/projects';

const record = {
  projectName: 'demo',
  prompt: 'notes',
  createdAt: 1,
  status: 'completed' as const,
  _id: 'proj-1',
  accessRole: 'owner' as const,
  cloudflareEnvVarsEncrypted: 'maf2.secret',
};

beforeEach(() => {
  authed.query.mockReset();
  authed.mutation.mockReset();
  pub.query.mockReset();
});

describe('authenticated project access', () => {
  test('maps a project the caller can see and hides nothing the query already removed', async () => {
    authed.query.mockResolvedValueOnce(record);
    const project = await getProject('demo');
    expect(project).toMatchObject({ name: 'demo', accessRole: 'owner' });
    expect(project).not.toHaveProperty('projectName');
    expect(authed.query.mock.calls[0]?.[1]).toEqual({ projectName: 'demo' });
  });

  test('returns null when Convex has no visible project', async () => {
    authed.query.mockResolvedValueOnce(null);
    await expect(getProject('missing')).resolves.toBeNull();
    authed.query.mockResolvedValueOnce(null);
    await expect(getFiles('missing')).resolves.toEqual([]);
    authed.query.mockResolvedValueOnce(null);
    await expect(getFile('missing', 'index.html')).resolves.toBeNull();
    authed.query.mockResolvedValueOnce(null);
    await expect(getFilesSnapshot('missing')).resolves.toBeNull();
  });

  test('reads files for a visible project and rejects a record that is not a project file', async () => {
    authed.query
      .mockResolvedValueOnce(record)
      .mockResolvedValueOnce([{ path: 'index.html', content: '<h1>', language: 'html', fileType: 'page' }]);
    await expect(getFiles('demo')).resolves.toEqual([
      { path: 'index.html', content: '<h1>', language: 'html', fileType: 'page' },
    ]);

    authed.query.mockResolvedValueOnce(record).mockResolvedValueOnce({ path: 'index.html', content: 'x' });
    await expect(getFile('demo', 'index.html')).resolves.toMatchObject({ path: 'index.html' });

    authed.query
      .mockResolvedValueOnce(record)
      .mockResolvedValueOnce({ files: [{ path: 'nope', content: 'x', language: 'exe', fileType: 'page' }], filesVersion: 2 });
    await expect(getFilesSnapshot('demo')).rejects.toThrow();
  });

  test('saveFiles sends the version the edit was based on', async () => {
    authed.query.mockResolvedValue(record);
    authed.mutation.mockResolvedValue({ filesVersion: 4 });
    const file = { path: 'index.html', content: '<h1>', language: 'html' as const, fileType: 'page' as const };
    await expect(saveFiles('demo', [file], 3)).resolves.toBe(4);
    expect(authed.mutation.mock.calls[0]?.[1]).toMatchObject({ projectId: 'proj-1', expectedVersion: 3 });

    authed.query.mockResolvedValueOnce(null);
    await expect(saveFiles('missing', [])).rejects.toThrow('Project not found');
  });

  test('versions, reservations, and Cloudflare config go through the signed-in client', async () => {
    authed.query.mockResolvedValue(record);
    await createProjectVersion('demo', 's'.repeat(300), []);
    expect(authed.mutation.mock.calls[0]?.[1].summary).toHaveLength(240);

    authed.mutation.mockResolvedValueOnce(null);
    await expect(reserveProjectName({ projectName: 'taken', prompt: 'x' })).resolves.toBe(false);
    authed.mutation.mockResolvedValueOnce('new-id');
    await expect(reserveProjectName({ projectName: 'fresh', prompt: 'x' })).resolves.toBe(true);

    authed.query.mockResolvedValueOnce(true);
    await expect(projectExists('demo')).resolves.toBe(true);

    authed.query.mockResolvedValueOnce('maf2.secret');
    await expect(getProjectCloudflareEnvVars('demo')).resolves.toBe('maf2.secret');

    await updateCloudflareProjectConfig({ projectName: 'demo', cloudflareProjectName: null });
    expect(authed.mutation).toHaveBeenCalledWith(expect.anything(), {
      projectName: 'demo',
      cloudflareProjectName: null,
    });

    await saveProject({ name: 'demo', prompt: 'notes', createdAt: 1, status: 'completed' });
    expect(authed.mutation.mock.calls.at(-1)?.[1]).toMatchObject({ projectName: 'demo', isPublished: false });

    authed.query.mockResolvedValueOnce([record]);
    await expect(getUserProjects()).resolves.toEqual([expect.objectContaining({ name: 'demo' })]);
    expect(pub.query).not.toHaveBeenCalled();
  });
});

describe('published reads', () => {
  test('use the anonymous client and never the caller token', async () => {
    pub.query.mockResolvedValueOnce({
      projectName: 'live',
      isPublished: true,
      html: '<h1>old</h1>',
    });
    await expect(getPublishedProject('live')).resolves.toEqual({
      name: 'live',
      isPublished: true,
      html: '<h1>old</h1>',
      favicon: undefined,
      globalSeo: undefined,
      seoData: undefined,
    });

    pub.query.mockResolvedValueOnce(null);
    await expect(getPublishedProject('hidden')).resolves.toBeNull();

    pub.query.mockResolvedValueOnce([{ path: 'styles.css', content: 'h1{}', language: 'css', fileType: 'style' }]);
    await expect(getPublishedFiles('live')).resolves.toEqual([
      { path: 'styles.css', content: 'h1{}', language: 'css', fileType: 'style' },
    ]);

    pub.query.mockResolvedValueOnce({ path: 'index.html', content: '<h1>' });
    await expect(getPublishedFile('live', 'index.html')).resolves.toMatchObject({ path: 'index.html' });
    expect(authed.query).not.toHaveBeenCalled();
    expect(authed.mutation).not.toHaveBeenCalled();
  });
});
