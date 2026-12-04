import { expect, listLoaded, test } from './fixtures';

test.describe('records', () => {
  test.beforeEach(async ({ page, tenant }) => {
    await tenant.signIn(page);
    // Adding a record before the list has loaded loses it from the page: see
    // the fixme test below.
    await listLoaded(page);
  });

  test('a new account starts with no records', async ({ page }) => {
    const records = page.getByRole('region', { name: 'Examples' });
    await expect(records.getByText('no records', { exact: true })).toBeVisible();
    await expect(records.getByText('No records yet.')).toBeVisible();
  });

  test('adding a record stores it and shows its key', async ({ page, tenant }) => {
    const records = page.getByRole('region', { name: 'Examples' });
    await records.getByLabel('Record name').fill('First record');
    await records.getByRole('button', { name: 'Add' }).click();

    await expect(records.getByRole('button', { name: 'First record', exact: true })).toBeVisible();
    await expect(records.getByText('1 record', { exact: true })).toBeVisible();

    // The new record is selected, and its key names this tenant's partition.
    const key = page.getByRole('region', { name: 'Where this record lives' });
    await expect(key).toContainText(`TENANT#${tenant.slug}`);
    await expect(key).toContainText('EXAMPLE#');

    await page.reload();
    await expect(records.getByRole('button', { name: 'First record', exact: true })).toBeVisible();
  });

  test('renaming a record with Enter saves it', async ({ page }) => {
    const records = page.getByRole('region', { name: 'Examples' });
    await records.getByLabel('Record name').fill('Old name');
    await records.getByLabel('Record name').press('Enter');
    await expect(records.getByRole('button', { name: 'Old name', exact: true })).toBeVisible();

    await records.getByRole('button', { name: 'Rename Old name' }).click();
    const field = records.getByLabel('New name for Old name');
    await field.fill('New name');
    await field.press('Enter');

    await expect(records.getByRole('button', { name: 'New name', exact: true })).toBeVisible();
    await page.reload();
    await expect(records.getByRole('button', { name: 'New name', exact: true })).toBeVisible();
    await expect(records.getByRole('button', { name: 'Old name', exact: true })).toHaveCount(0);
  });

  test('Escape cancels a rename', async ({ page }) => {
    const records = page.getByRole('region', { name: 'Examples' });
    await records.getByLabel('Record name').fill('Keep me');
    await records.getByLabel('Record name').press('Enter');

    await records.getByRole('button', { name: 'Rename Keep me' }).click();
    const field = records.getByLabel('New name for Keep me');
    await field.fill('Changed');
    await field.press('Escape');

    await expect(records.getByRole('button', { name: 'Keep me', exact: true })).toBeVisible();
    await expect(records.getByRole('button', { name: 'Changed', exact: true })).toHaveCount(0);
  });

  test('a delete can be undone before it is sent', async ({ page }) => {
    const records = page.getByRole('region', { name: 'Examples' });
    await records.getByLabel('Record name').fill('Nearly gone');
    await records.getByLabel('Record name').press('Enter');
    await expect(records.getByRole('button', { name: 'Nearly gone', exact: true })).toBeVisible();

    await records.getByRole('button', { name: 'Delete Nearly gone' }).click();
    await expect(records.getByRole('button', { name: 'Nearly gone', exact: true })).toHaveCount(0);
    await page.getByRole('button', { name: 'Undo' }).click();
    await expect(records.getByRole('button', { name: 'Nearly gone', exact: true })).toBeVisible();

    await page.reload();
    await expect(records.getByRole('button', { name: 'Nearly gone', exact: true })).toBeVisible();
  });

  test('a delete left alone is sent and the record is gone', async ({ page }) => {
    const records = page.getByRole('region', { name: 'Examples' });
    await records.getByLabel('Record name').fill('Going');
    await records.getByLabel('Record name').press('Enter');
    await expect(records.getByRole('button', { name: 'Going', exact: true })).toBeVisible();

    // The DELETE is held for five seconds so it can be undone, then sent.
    const deleted = page.waitForResponse(
      (response) => response.request().method() === 'DELETE' && response.url().includes('/api/example/'),
    );
    await records.getByRole('button', { name: 'Delete Going' }).click();
    // Keep the pointer off the toast: hovering it stops the clock.
    await page.mouse.move(0, 0);
    expect((await deleted).ok()).toBe(true);

    await page.reload();
    await expect(records.getByText('No records yet.')).toBeVisible();
  });

  test('the request log shows each call with its tenant', async ({ page, tenant }) => {
    const records = page.getByRole('region', { name: 'Examples' });
    await records.getByLabel('Record name').fill('Logged');
    await records.getByLabel('Record name').press('Enter');
    await expect(records.getByRole('button', { name: 'Logged', exact: true })).toBeVisible();

    const log = page.getByRole('region', { name: 'Request log' });
    await expect(log).toContainText('POST');
    await expect(log).toContainText('/api/example');
    await expect(log).toContainText('201');
    await expect(log).toContainText(tenant.slug);
  });

  // Found by this suite. A record added while the first GET /api/example is
  // still out is stored (201), then the list's answer replaces the page's
  // rows and the record vanishes until a reload. See loadRecords and create
  // in src/frontend/src/demo/use-signed-in.ts.
  test.fixme('a record added while the list is still loading stays on the page', async ({ page, tenant }) => {
    await page.route('**/api/example', async (route) => {
      if (route.request().method() !== 'GET') return route.continue();
      // Hold the list's answer, taken before the record exists, until after the add.
      const response = await route.fetch();
      await new Promise((resolve) => setTimeout(resolve, 1000));
      await route.fulfill({ response });
    });
    const listed = page.waitForResponse(
      (response) => response.request().method() === 'GET' && response.url().endsWith('/api/example'),
    );
    await tenant.signIn(page);

    const records = page.getByRole('region', { name: 'Examples' });
    await records.getByLabel('Record name').fill('Early');
    await records.getByLabel('Record name').press('Enter');
    await listed;

    await expect(records.getByText('1 record', { exact: true })).toBeVisible();
    await expect(records.getByRole('button', { name: 'Early', exact: true })).toBeVisible();
  });
});
