import { expect, test, type Cookie, type Page } from '@playwright/test';

async function login(page: Page) {
  const { user } = test.info().project.metadata;
  await page.goto('/', { waitUntil: 'domcontentloaded' });
  await page.locator('input[name="login"]').fill(user.email);
  await page.locator('input[name="password"]').fill(user.password);
  await page.locator('button[type="submit"]').click();
  await expect(page.locator('[data-test-id="csr-identity"]')).toContainText(
    'Hostname',
  );
}

test('login and sign out', async ({ page, context }) => {
  const authorizationRequest = page.waitForRequest((request) =>
    request.url().startsWith('https://idp.localhost:9001/auth?'),
  );
  await login(page);
  const authorization = new URL((await authorizationRequest).url());
  expect(authorization.searchParams.get('code_challenge_method')).toBe('S256');
  expect(authorization.searchParams.get('code_challenge')).toMatch(
    /^[A-Za-z0-9_-]{43}$/,
  );

  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page.locator('input[name="login"]')).toBeVisible();
  const names = (await context.cookies()).map((cookie) => cookie.name);
  expect(names).not.toContain('__Host-sess');
  expect(names).not.toContain('dex_session');
  expect(await page.pageErrors()).toEqual([]);
});

test.describe('authenticated session', () => {
  test.describe.configure({ mode: 'default' });

  let cookies: Cookie[] | undefined;

  test.beforeEach(async ({ page, context }) => {
    if (!cookies) {
      await login(page);
      cookies = await context.cookies();
      return;
    }

    await context.addCookies(cookies);
    await page.goto('/', { waitUntil: 'domcontentloaded' });
    await expect(page.locator('[data-test-id="csr-identity"]')).toContainText(
      'Hostname',
    );
  });

  test('retrieve userinfo with the session access token', async ({
    page,
    baseURL,
  }) => {
    const response = await page.request.get('/session/userinfo', {
      maxRedirects: 0,
    });
    await expect(response).toBeOK();
    expect((await response.json()).aud).toBe(baseURL);
  });

  test('exchange the session ID token for a whoami access token', async ({
    page,
    baseURL,
  }) => {
    const response = await page.request.get('/whoami', { maxRedirects: 0 });
    await expect(response).toBeOK();
    const authorization = (await response.text()).match(
      /^Authorization: (Bearer \S+)/im,
    );
    expect(authorization).toBeTruthy();
    const userinfo = await page.request.get(
      'https://idp.localhost:9001/userinfo',
      {
        headers: { Authorization: authorization![1] },
        maxRedirects: 0,
      },
    );
    await expect(userinfo).toBeOK();
    const claims = await userinfo.json();
    expect(claims.aud).toContain('http://whoami');
    expect(claims.azp).toBe(baseURL);
    expect(await page.pageErrors()).toEqual([]);
  });

  test('popup recovery using the IdP session', async ({ page, context }) => {
    await context.clearCookies({ name: '__Host-sess' });

    await page.getByRole('button', { name: 'Revalidate /whoami' }).click();
    const signIn = page.getByRole('button', { name: 'Sign back in' });
    const opened = page.waitForEvent('popup');
    await signIn.click();
    const popup = await opened;
    if (!popup.isClosed()) await popup.waitForEvent('close');

    await expect(signIn).toBeHidden();
    const response = await page.request.get('/whoami', { maxRedirects: 0 });
    await expect(response).toBeOK();
    expect(await page.pageErrors()).toEqual([]);
  });

  test('popup recovery using credentials', async ({ page, context }) => {
    await context.clearCookies();

    await page.getByRole('button', { name: 'Revalidate /whoami' }).click();
    const signIn = page.getByRole('button', { name: 'Sign back in' });
    const opened = page.waitForEvent('popup');
    await signIn.click();
    const popup = await opened;

    const { user } = test.info().project.metadata;
    await popup.locator('input[name="login"]').fill(user.email);
    await popup.locator('input[name="password"]').fill(user.password);
    const closed = popup.waitForEvent('close');
    await popup.locator('button[type="submit"]').click();
    await closed;

    await expect(signIn).toBeHidden();
    const response = await page.request.get('/whoami', { maxRedirects: 0 });
    await expect(response).toBeOK();
    expect(await page.pageErrors()).toEqual([]);
  });
});

test('sign-out fetch without a session returns 401', async ({ request }) => {
  const response = await request.get('/session/logout', { maxRedirects: 0 });
  expect(response.status()).toBe(401);
});

test('sign-out navigation without a session starts login', async ({ page }) => {
  await page.goto('/session/logout');
  await expect(page.locator('input[name="login"]')).toBeVisible();
});

test('sign out without the app session', async ({ page, context }) => {
  await login(page);
  await context.clearCookies({ name: '__Host-sess' });

  await page.goto('/session/logout');
  await expect(page.locator('input[name="login"]')).toBeVisible();
  const names = (await context.cookies()).map((cookie) => cookie.name);
  expect(names).not.toContain('__Host-sess');
  expect(names).not.toContain('dex_session');
  expect(await page.pageErrors()).toEqual([]);
});

test('sign out without the IdP session', async ({ page, context }) => {
  await login(page);
  await expect(
    await page.request.post('https://idp.localhost:9001/logout'),
  ).toBeOK();

  await page.goto('/session/logout');
  await expect(page.locator('input[name="login"]')).toBeVisible();
  const names = (await context.cookies()).map((cookie) => cookie.name);
  expect(names).not.toContain('__Host-sess');
  expect(names).not.toContain('dex_session');
  expect(await page.pageErrors()).toEqual([]);
});

test('reject direct access to the app server', async ({ request }) => {
  const response = await request.get('http://127.0.0.1:6173/', {
    maxRedirects: 0,
    timeout: 1_000,
  });

  expect(response.status()).toBe(403);
  expect(await response.text()).toBe('Forbidden');
});
