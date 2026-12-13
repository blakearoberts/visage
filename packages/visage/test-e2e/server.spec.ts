import { expect, test } from '@playwright/test';

test('login and sign out', async ({ page, context }) => {
  const { user } = test.info().project.metadata;
  await page.goto('/', { waitUntil: 'domcontentloaded' });
  await page.locator('input[name="login"]').fill(user.email);
  await page.locator('input[name="password"]').fill(user.password);
  await page.locator('button[type="submit"]').click();
  await expect(page.locator('[data-test-id="ssr-identity"]')).toContainText(
    user.email,
  );
  await expect(page.locator('[data-test-id="csr-identity"]')).toContainText(
    'Hostname',
  );

  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page.locator('input[name="login"]')).toBeVisible();
  const names = (await context.cookies()).map((cookie) => cookie.name);
  expect(names).not.toContain('__Host-sess');
  expect(names).not.toContain('dex_session');
  expect(await page.pageErrors()).toEqual([]);
});

test('reject direct access to the app server', async ({ request }) => {
  const response = await request.get('http://127.0.0.1:6175/', {
    maxRedirects: 0,
    timeout: 1_000,
  });

  expect(response.status()).toBe(403);
  expect(await response.text()).toBe('Forbidden');
});
