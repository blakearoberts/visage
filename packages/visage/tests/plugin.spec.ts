import { expect, test, type Page } from '@playwright/test';

async function login(page: Page) {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const { user } = test.info().project.metadata;
  const authorizationRequest = page.waitForRequest((request) =>
    request.url().startsWith('https://idp.localhost:9001/auth?'),
  );
  await page.goto('/', { waitUntil: 'domcontentloaded' });
  const authorization = new URL((await authorizationRequest).url());
  expect(authorization.searchParams.get('code_challenge_method')).toBe('S256');
  expect(authorization.searchParams.get('code_challenge')).toMatch(
    /^[A-Za-z0-9_-]{43}$/,
  );

  await page.locator('input[name="login"]').fill(user.email);
  await page.locator('input[name="password"]').fill(user.password);
  await page.locator('button[type="submit"]').click();

  await expect(page.locator('[data-test-id="csr-identity"]')).toContainText(
    'Hostname',
  );
  expect(errors).toEqual([]);
}

test('reject direct host requests to the app server', async ({ request }) => {
  const response = await request.get('http://127.0.0.1:6173/', {
    maxRedirects: 0,
    timeout: 1_000,
  });

  expect(response.status()).toBe(403);
  expect(await response.text()).toBe('Forbidden');
});

test('session recovery reuses the IdP session through the popup', async ({
  page,
  context,
}) => {
  await login(page);
  await context.clearCookies({ name: '__Host-sess' });
  await page.getByRole('button', { name: 'Revalidate' }).click();
  await expect(
    page.getByRole('button', { name: 'Sign back in' }),
  ).toBeVisible();
  const popupPromise = page.waitForEvent('popup');
  await page.getByRole('button', { name: 'Sign back in' }).click();
  const popup = await popupPromise;
  await expect.poll(() => popup.isClosed()).toBe(true);
  await expect(page.getByRole('button', { name: 'Sign back in' })).toBeHidden();
});

test('session recovery requires credentials without an IdP session', async ({
  page,
  context,
}) => {
  await login(page);
  await context.clearCookies();
  await page.getByRole('button', { name: 'Revalidate' }).click();
  await expect(
    page.getByRole('button', { name: 'Sign back in' }),
  ).toBeVisible();
  const popupPromise = page.waitForEvent('popup');
  await page.getByRole('button', { name: 'Sign back in' }).click();
  const popup = await popupPromise;
  await expect(popup.locator('input[name="login"]')).toBeVisible();
  const { user } = test.info().project.metadata;
  await popup.locator('input[name="login"]').fill(user.email);
  await popup.locator('input[name="password"]').fill(user.password);
  await popup.locator('button[type="submit"]').click();
  await expect.poll(() => popup.isClosed()).toBe(true);
  await expect(page.getByRole('button', { name: 'Sign back in' })).toBeHidden();
});

test('sign out ends app and IdP sessions and starts a fresh login', async ({
  page,
}) => {
  await login(page);
  await page.getByRole('button', { name: 'Sign out', exact: true }).click();
  await expect(page.locator('input[name="login"]')).toBeVisible();
  const names = (await page.context().cookies()).map((cookie) => cookie.name);
  expect(names).not.toContain('__Host-sess');
  expect(names).not.toContain('dex_session');
});

test('sign-out fetch without an app session returns 401', async ({
  request,
}) => {
  expect(
    (await request.get('/session/logout', { maxRedirects: 0 })).status(),
  ).toBe(401);
});

test('sign-out navigation without an app or IdP session reaches login', async ({
  page,
}) => {
  await page.goto('/session/logout');
  await expect(page.locator('input[name="login"]')).toBeVisible();
});

test('sign-out navigation with only an IdP session ends app and IdP sessions', async ({
  page,
  context,
}) => {
  await login(page);
  await context.clearCookies({ name: '__Host-sess' });
  await page.goto('/session/logout');
  await expect(page.locator('input[name="login"]')).toBeVisible();
  const names = (await page.context().cookies()).map((cookie) => cookie.name);
  expect(names).not.toContain('__Host-sess');
  expect(names).not.toContain('dex_session');
});

test('sign out after the IdP session ends clears the app session and reaches login', async ({
  page,
}) => {
  await login(page);
  await expect(
    await page.request.post('https://idp.localhost:9001/logout'),
  ).toBeOK();
  await page.goto('/session/logout');
  await expect(page.locator('input[name="login"]')).toBeVisible();
  const names = (await page.context().cookies()).map((cookie) => cookie.name);
  expect(names).not.toContain('__Host-sess');
  expect(names).not.toContain('dex_session');
});
