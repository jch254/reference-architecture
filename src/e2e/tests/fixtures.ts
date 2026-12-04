import { randomInt, randomUUID } from 'crypto';

import { BrowserContext, expect, Page, test as base } from '@playwright/test';

import { COOKIE_SECRET, PORT } from '../playwright.config';

export interface Tenant {
  slug: string;
  /** Origin of the tenant as the browser sees it. */
  url: string;
  /**
   * Signs `page` in as `email` through the real magic-link route. The first
   * email to sign in to a tenant becomes its admin.
   */
  signIn(page: Page, email?: string): Promise<string>;
  /** Asks the API for a sign-in token without sending the email. */
  token(page: Page, email: string): Promise<string>;
}

/**
 * The API allows ten calls a minute per route from one address, and five for
 * sign-in links. The app trusts one proxy hop, so a forwarded address gives
 * each browser context its own allowance, as each visitor has in production.
 */
export async function ownAddress(context: BrowserContext): Promise<void> {
  const address = `10.${randomInt(256)}.${randomInt(256)}.${randomInt(1, 255)}`;
  await context.setExtraHTTPHeaders({ 'x-forwarded-for': address });
}

async function requestToken(page: Page, origin: string, email: string): Promise<string> {
  // Runs in the page, so the browser resolves `<slug>.localhost` and the
  // request reaches the tenant by its host, as a real one does.
  if (!page.url().startsWith(origin)) await page.goto(origin);
  const result = await page.evaluate(
    async ([address, secret]) => {
      const res = await fetch('/api/auth/request-link', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-cookie-secret': secret },
        body: JSON.stringify({ email: address }),
      });
      return { status: res.status, body: await res.json() };
    },
    [email, COOKIE_SECRET] as const,
  );
  expect(result.status, 'sign-in token request').toBe(201);
  return result.body.data.token as string;
}

/**
 * `tenant`: a brand new tenant on a subdomain of its own, so tests run in
 * parallel without seeing each other's records.
 */
export const test = base.extend<{ tenant: Tenant }>({
  context: async ({ context }, use) => {
    await ownAddress(context);
    await use(context);
  },

  tenant: async ({}, use) => {
    const slug = `e2e-${randomUUID().slice(0, 8)}`;
    const url = `http://${slug}.localhost:${PORT}`;

    await use({
      slug,
      url,
      token: (page, email) => requestToken(page, url, email),
      async signIn(page, email = `owner@${slug}.test`) {
        const token = await requestToken(page, url, email);
        await page.goto(`${url}/api/auth/verify?token=${token}&web=1`);
        await expect(page.getByRole('button', { name: 'Sign out' })).toBeVisible();
        return email;
      },
    });
  },
});

/**
 * Waits for the signed-in page to have its list. The record count appears
 * once GET /api/example has answered.
 */
export async function listLoaded(page: Page): Promise<void> {
  await expect(page.getByRole('region', { name: 'Examples' }).locator('.records-count')).toBeVisible();
}

export { expect };
