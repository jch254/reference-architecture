import { randomUUID } from 'crypto';

import { expect, listLoaded, ownAddress, test } from './fixtures';
import { COOKIE_SECRET, PORT } from '../playwright.config';

test.describe('isolation', () => {
  test("one tenant cannot see another tenant's records", async ({ page, tenant, browser }) => {
    await tenant.signIn(page);
    await listLoaded(page);
    const records = page.getByRole('region', { name: 'Examples' });
    await records.getByLabel('Record name').fill('Tenant A only');
    await records.getByLabel('Record name').press('Enter');
    await expect(records.getByRole('button', { name: 'Tenant A only', exact: true })).toBeVisible();

    // A second visitor, on a tenant of their own.
    const other = `e2e-${randomUUID().slice(0, 8)}`;
    const otherUrl = `http://${other}.localhost:${PORT}`;
    const context = await browser.newContext();
    await ownAddress(context);
    const otherPage = await context.newPage();
    await otherPage.goto(otherUrl);
    const token = await otherPage.evaluate(
      async ([secret]) => {
        const res = await fetch('/api/auth/request-link', {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-cookie-secret': secret },
          body: JSON.stringify({ email: 'owner@other.test' }),
        });
        return (await res.json()).data.token as string;
      },
      [COOKIE_SECRET] as const,
    );
    await otherPage.goto(`${otherUrl}/api/auth/verify?token=${token}&web=1`);

    const otherRecords = otherPage.getByRole('region', { name: 'Examples' });
    await expect(otherRecords.getByText('No records yet.')).toBeVisible();
    await expect(otherPage.getByText('Tenant A only')).toHaveCount(0);

    // The same holds one level down, at the API.
    const list = await otherPage.evaluate(async () => (await (await fetch('/api/example')).json()).data);
    expect(list).toEqual([]);
    await context.close();
  });

  test("a session from one tenant is refused on another tenant's host", async ({ page, tenant, context }) => {
    await tenant.signIn(page);
    const [session] = (await context.cookies(tenant.url)).filter((cookie) => cookie.name === '__session');
    expect(session, 'the session cookie').toBeTruthy();

    // Replay the signed cookie against a different tenant.
    const other = `e2e-${randomUUID().slice(0, 8)}`;
    const otherUrl = `http://${other}.localhost:${PORT}`;
    await context.addCookies([{ name: session.name, value: session.value, url: otherUrl }]);
    await page.goto(otherUrl);

    await expect(page.getByRole('button', { name: 'Send link' })).toBeVisible();
    expect(await page.evaluate(async () => (await fetch('/api/example')).status)).toBe(401);
  });

  test('a token for one tenant does not sign you in to another', async ({ page, tenant }) => {
    const token = await tenant.token(page, 'owner@example.test');
    const other = `e2e-${randomUUID().slice(0, 8)}`;

    await page.goto(`http://${other}.localhost:${PORT}/api/auth/verify?token=${token}&web=1`);
    await expect(page.getByRole('heading', { level: 1 })).toContainText('That link did not');
    await expect(page.getByRole('button', { name: 'Sign out' })).toHaveCount(0);
  });
});
