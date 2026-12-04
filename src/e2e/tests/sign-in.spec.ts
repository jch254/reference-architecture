import { expect, test } from './fixtures';

test.describe('magic-link sign-in', () => {
  test('asking for a link says to check your email', async ({ page, tenant }) => {
    await page.goto(tenant.url);
    await page.getByLabel('Sign in with a magic link').fill('owner@example.test');
    await page.getByRole('button', { name: 'Send link' }).click();

    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Check your email.');
    await expect(page.getByText('owner@example.test', { exact: true })).toBeVisible();

    await page.getByRole('button', { name: 'Use a different email' }).click();
    await expect(page.getByRole('button', { name: 'Send link' })).toBeVisible();
  });

  test('opening the link signs you in, and the session survives a reload', async ({ page, tenant }) => {
    const email = await tenant.signIn(page);

    await expect(page).toHaveURL(`${tenant.url}/`);
    await expect(page.getByText(email).first()).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Examples' })).toBeVisible();

    await page.reload();
    await expect(page.getByRole('button', { name: 'Sign out' })).toBeVisible();
    await expect(page.getByText(email).first()).toBeVisible();
  });

  test('a link works once', async ({ page, tenant }) => {
    const token = await tenant.token(page, 'owner@example.test');
    const link = `${tenant.url}/api/auth/verify?token=${token}&web=1`;

    await page.goto(link);
    await expect(page.getByRole('button', { name: 'Sign out' })).toBeVisible();
    await page.getByRole('button', { name: 'Sign out' }).click();
    await expect(page.getByRole('button', { name: 'Send link' })).toBeVisible();

    await page.goto(link);
    await expect(page.getByRole('heading', { level: 1 })).toContainText('That link did not');
    await expect(page.getByText('already been used or has expired')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Sign out' })).toHaveCount(0);
  });

  test('a made-up token signs nobody in', async ({ page, tenant }) => {
    await page.goto(`${tenant.url}/api/auth/verify?token=${'ab'.repeat(32)}&web=1`);
    await expect(page.getByRole('heading', { level: 1 })).toContainText('That link did not');
    await expect(page.getByRole('button', { name: 'Send link' })).toBeVisible();
  });

  test('signing out ends the session', async ({ page, tenant }) => {
    await tenant.signIn(page);
    await page.getByRole('button', { name: 'Sign out' }).click();
    await expect(page.getByRole('button', { name: 'Send link' })).toBeVisible();

    await page.reload();
    await expect(page.getByRole('button', { name: 'Send link' })).toBeVisible();
    expect(await page.evaluate(async () => (await fetch('/api/example')).status)).toBe(401);
  });
});
