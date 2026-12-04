import { expect, test } from './fixtures';

test.describe('signed out', () => {
  test('the page loads with its deployment readout and no errors', async ({ page, tenant }) => {
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    page.on('console', (message) => {
      if (message.type() !== 'error') return;
      // The session check answers 401 for a signed-out visitor, by design.
      if (message.text().includes('401')) return;
      errors.push(message.text());
    });

    await page.goto(tenant.url);

    await expect(page.getByRole('heading', { level: 1 })).toContainText('The baseline I copy');
    await expect(page.getByLabel('Sign in with a magic link')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Send link' })).toBeEnabled();

    // The page shows the calls it made to load, starting with the public config.
    const log = page.getByRole('region', { name: 'Request log' });
    await expect(log).toContainText('/api/config');
    await expect(log).toContainText('200');

    expect(errors).toEqual([]);
  });

  test('the API refuses a visitor with no session', async ({ page, tenant }) => {
    await page.goto(tenant.url);
    const statuses = await page.evaluate(async () => {
      const paths = ['/api/example', '/api/me', '/api/auth/check', '/api/auth/session'];
      return Promise.all(paths.map(async (path) => (await fetch(path)).status));
    });
    expect(statuses).toEqual([401, 401, 401, 401]);
  });

  test('a path the web app does not know still serves the app', async ({ page, tenant }) => {
    await page.goto(`${tenant.url}/somewhere/else`);
    await expect(page.getByRole('button', { name: 'Send link' })).toBeVisible();
  });
});
