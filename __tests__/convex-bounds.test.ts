/// <reference types="vite/client" />
import { describe, expect, test } from 'vitest';
import { convexTest } from 'convex-test';
import schema from '@/convex/schema';
import { api } from '@/convex/_generated/api';

const modules = import.meta.glob('../convex/**/*.ts');
const ALICE = { subject: 'user_alice', email: 'alice@example.com', emailVerified: true };

describe('Convex read and write bounds', () => {
  test('file reads stop at the project cap and a rewrite refuses the overflow', async () => {
    const t = convexTest(schema, modules);
    await t.withIdentity(ALICE).mutation(api.projects.reserveProjectName, { projectName: 'bounded', prompt: 'p' });
    const project = (await t.withIdentity(ALICE).query(api.projects.getProject, { projectName: 'bounded' }))!;
    await t.run(async (ctx) => {
      for (let i = 0; i < 301; i++) {
        await ctx.db.insert('projectFiles', {
          projectId: project._id,
          path: `f${i}.html`,
          content: 'x',
          language: 'html',
          fileType: 'page',
          createdAt: 1,
          updatedAt: 1,
        });
      }
    });

    const files = await t.withIdentity(ALICE).query(api.files.getFilesByProject, { projectId: project._id });
    expect(files).toHaveLength(300);
    await expect(
      t.withIdentity(ALICE).mutation(api.files.saveFiles, {
        projectId: project._id,
        files: [{ path: 'only.html', content: 'x', language: 'html', fileType: 'page' }],
      })
    ).rejects.toThrow(/too many files/);
    await expect(
      t.withIdentity(ALICE).mutation(api.files.saveFile, {
        projectId: project._id,
        path: 'extra.html',
        content: 'x',
        language: 'html',
        fileType: 'page',
      })
    ).rejects.toThrow(/too many files/);
  });

  test('saved components are capped', async () => {
    const t = convexTest(schema, modules);
    await t.run(async (ctx) => {
      for (let i = 0; i < 100; i++) {
        await ctx.db.insert('savedComponents', {
          userId: ALICE.subject,
          name: `component-${i}`,
          path: 'partial.html',
          content: '<p>x</p>',
          language: 'html',
          fileType: 'partial',
          createdAt: i,
          updatedAt: i,
        });
      }
    });
    const listed = await t.withIdentity(ALICE).query(api.components.list, {});
    expect(listed).toHaveLength(100);
    await expect(
      t.withIdentity(ALICE).mutation(api.components.save, {
        name: 'one-more',
        path: 'partial.html',
        content: '<p>y</p>',
        language: 'html',
        fileType: 'partial',
      })
    ).rejects.toThrow(/up to 100/);
  });

  test('messages and run prompts reject oversized input', async () => {
    const t = convexTest(schema, modules);
    await t.withIdentity(ALICE).mutation(api.projects.reserveProjectName, { projectName: 'notes', prompt: 'p' });
    const project = (await t.withIdentity(ALICE).query(api.projects.getProject, { projectName: 'notes' }))!;
    await expect(
      t.withIdentity(ALICE).mutation(api.conversations.appendMessage, {
        projectId: project._id,
        role: 'user',
        content: 'x'.repeat(100_001),
      })
    ).rejects.toThrow(/too long/);
    await expect(
      t.withIdentity(ALICE).mutation(api.conversations.createRun, {
        projectId: project._id,
        kind: 'discuss',
        prompt: 'x'.repeat(20_001),
      })
    ).rejects.toThrow(/too long/);
  });
});
