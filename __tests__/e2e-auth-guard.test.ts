import { afterEach, describe, expect, test } from 'vitest';
import { GET, POST } from '@/app/api/e2e/convex/route';
import { E2E_AUTH_ENV, isE2eAuthEnabled } from '@/lib/e2e-auth';
import { E2E_EDITOR_ID, E2E_OWNER_ID } from '../e2e/support/users';

const originalNodeEnv = process.env.NODE_ENV;
const originalFlag = process.env[E2E_AUTH_ENV];

function setNodeEnv(value: typeof originalNodeEnv) {
  const env = process.env as { NODE_ENV?: string };
  if (value === undefined) delete env.NODE_ENV;
  else env.NODE_ENV = value;
}

afterEach(() => {
  setNodeEnv(originalNodeEnv);
  if (originalFlag === undefined) delete process.env[E2E_AUTH_ENV];
  else process.env[E2E_AUTH_ENV] = originalFlag;
});

describe('e2e auth guard', () => {
  test('stays off in production even when the flag is set', () => {
    setNodeEnv('production');
    process.env[E2E_AUTH_ENV] = '1';
    expect(isE2eAuthEnabled()).toBe(false);
    expect(isE2eAuthEnabled(process.env, ['node', 'next', 'dev'])).toBe(false);
  });

  test('stays off for build and start even outside production', () => {
    setNodeEnv('development');
    process.env[E2E_AUTH_ENV] = '1';
    expect(isE2eAuthEnabled(process.env, ['node', 'next', 'build'])).toBe(false);
    expect(isE2eAuthEnabled(process.env, ['node', 'next', 'start', '--port', '3100'])).toBe(false);
  });

  test('requires the flag to be exactly 1', () => {
    setNodeEnv('development');
    delete process.env[E2E_AUTH_ENV];
    expect(isE2eAuthEnabled(process.env, ['node', 'next', 'dev'])).toBe(false);
    process.env[E2E_AUTH_ENV] = 'true';
    expect(isE2eAuthEnabled(process.env, ['node', 'next', 'dev'])).toBe(false);
    process.env[E2E_AUTH_ENV] = '1';
    expect(isE2eAuthEnabled(process.env, ['node', 'next', 'dev'])).toBe(true);
  });

  test('the bridge route is closed when the seam is off', async () => {
    setNodeEnv('production');
    process.env[E2E_AUTH_ENV] = '1';
    expect((await GET()).status).toBe(404);
    expect((await POST(new Request('http://localhost/api/e2e/convex', { method: 'POST', body: '{}' }))).status).toBe(404);

    setNodeEnv('development');
    delete process.env[E2E_AUTH_ENV];
    expect((await GET()).status).toBe(404);
  });
});

describe('e2e convex backend', () => {
  test('runs the real role checks for owner and editor', async () => {
    setNodeEnv('development');
    process.env[E2E_AUTH_ENV] = '1';
    const { dispatchE2eConvex } = await import('../e2e/support/backend');
    const name = `guard${Date.now().toString(36)}`;

    const id = await dispatchE2eConvex(
      'mutation',
      'projects:reserveProjectName',
      { projectName: name, prompt: 'shared' },
      E2E_OWNER_ID,
    );
    expect(id).toBeTruthy();

    const owned = (await dispatchE2eConvex('query', 'projects:getProject', { projectName: name }, E2E_OWNER_ID)) as {
      accessRole: string;
      _id: string;
    };
    expect(owned.accessRole).toBe('owner');

    expect(await dispatchE2eConvex('query', 'projects:getProject', { projectName: name }, E2E_EDITOR_ID)).toBeNull();

    const inviteId = await dispatchE2eConvex(
      'mutation',
      'collaboration:createInvite',
      { projectId: owned._id, role: 'editor' },
      E2E_OWNER_ID,
    );
    await dispatchE2eConvex('mutation', 'collaboration:acceptInvite', { inviteId }, E2E_EDITOR_ID);
    const shared = (await dispatchE2eConvex('query', 'projects:getProject', { projectName: name }, E2E_EDITOR_ID)) as {
      accessRole: string;
    };
    expect(shared.accessRole).toBe('editor');

    await expect(
      dispatchE2eConvex('mutation', 'projects:deleteProject', { projectName: name }, E2E_EDITOR_ID),
    ).rejects.toThrow(/Unauthorized/);
  });

  test('refuses to boot when the seam is off', async () => {
    setNodeEnv('production');
    process.env[E2E_AUTH_ENV] = '1';
    const { dispatchE2eConvex } = await import('../e2e/support/backend');
    await expect(dispatchE2eConvex('query', 'projects:getUserProjects', {}, E2E_OWNER_ID)).rejects.toThrow(/disabled/i);
  });
});
