import { expect, test, type Page } from '@playwright/test';

test.describe.configure({ mode: 'serial' });

const OWNER = 'owner@e2e.test';
const EDITOR = 'editor@e2e.test';

async function signIn(page: Page, email: string) {
  await page.goto('/');
  // Next's client navigation does not settle while the dev server is compiling,
  // so Playwright's click waits forever on a reload of "/". A DOM click still
  // runs the button, and the URL wait covers the route it opens.
  await page.getByRole('button', { name: 'Sign in' }).evaluate((button: HTMLButtonElement) => button.click());
  await page.waitForURL(/\/handler\/sign-in/);
  await page.getByRole('button', { name: `Sign in as ${email}` }).click();
  await expect(page.getByRole('button', { name: `Account menu for ${email}` })).toBeVisible();
}

test('sign-in establishes a session and sign-out clears it', async ({ page }) => {
  test.setTimeout(60_000);
  await signIn(page, OWNER);
  await page.getByRole('button', { name: `Account menu for ${OWNER}` }).click();
  await page.getByRole('menuitem', { name: 'Sign out' }).click();
  await expect(page.getByRole('button', { name: 'Sign in' })).toBeVisible();
});

test('a signed-in user can create a project and finish a build', async ({ page }) => {
  test.setTimeout(90_000);
  await signIn(page, OWNER);
  await page.getByLabel('Describe the application you want').fill('A desk that tracks freelance invoices');
  await page.getByRole('button', { name: 'Build this' }).click();
  await page.waitForURL(/\/edit\/[a-z0-9-]+$/);
  // The file tree starts collapsed. The conversation is what shows the build finished.
  await expect(page.getByText('Built the initial project with 3 files.')).toBeVisible({ timeout: 60_000 });
  await expect(page.getByRole('listitem').filter({ hasText: 'index.html' })).toBeVisible();
});

test('stopping a build cancels the run', async ({ page }) => {
  test.setTimeout(60_000);
  await signIn(page, OWNER);
  await page.getByLabel('Describe the application you want').fill('E2E_HOLD a notes app that waits');
  await page.getByRole('button', { name: 'Build this' }).click();
  await page.waitForURL(/\/edit\/e2e-hold/);
  await page.getByRole('button', { name: 'Stop' }).click({ timeout: 20_000 });
  await expect(page.getByText('Build cancelled', { exact: true })).toBeVisible();
});

test('an editor can join a project and is refused owner-only operations', async ({ page, browser }) => {
  const name = `board${Date.now().toString(36)}`;
  await signIn(page, OWNER);

  const created = await page.request.post('/api/check-name', {
    data: { name, prompt: 'A shared invoice board' },
  });
  expect(created.ok(), await created.text()).toBe(true);

  await page.goto(`/edit/${name}/settings`);
  await page.getByRole('button', { name: 'Create an invite link' }).click();
  const inviteButton = page.getByRole('button', { name: 'Copy the invite link' });
  await expect(inviteButton).toBeVisible();
  const invitePath = (await inviteButton.innerText()).match(/\/invite\/\S+/)?.[0];
  expect(invitePath).toBeTruthy();

  const editorContext = await browser.newContext();
  const editorPage = await editorContext.newPage();
  try {
    await signIn(editorPage, EDITOR);
    await editorPage.goto(invitePath!);
    await editorPage.getByRole('button', { name: 'Accept as editor' }).click();
    await editorPage.waitForURL(new RegExp(`/edit/${name}`));

    await editorPage.goto('/projects');
    const projectLink = editorPage.getByRole('link', { name, exact: true });
    await expect(projectLink).toBeVisible();
    await expect(projectLink.locator('..').getByText('editor', { exact: true })).toBeVisible();
    await editorPage.getByRole('button', { name: `More actions for ${name}` }).click();
    await expect(editorPage.getByRole('menuitem', { name: 'Delete project' })).toHaveCount(0);

    await editorPage.goto(`/edit/${name}/settings`);
    await expect(editorPage.getByRole('button', { name: 'Create an invite link' })).toHaveCount(0);
    await expect(editorPage.getByText('Only you can manage this')).toHaveCount(0);

    const denied = await editorPage.request.post('/api/cloudflare/plan', { data: { projectName: name } });
    expect(denied.status()).toBe(403);

    const ownerPlan = await page.request.post('/api/cloudflare/plan', { data: { projectName: name } });
    expect(ownerPlan.status()).toBe(400);
    expect(await ownerPlan.json()).toMatchObject({ code: 'CLOUDFLARE_NOT_CONNECTED' });
  } finally {
    await editorContext.close();
  }
});
