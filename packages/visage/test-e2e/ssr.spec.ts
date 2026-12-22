import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { setTimeout } from 'node:timers/promises';

import { expect, test, type ElementHandle, type Page } from '@playwright/test';

// The reload tests edit the same renderer.
test.describe.configure({ mode: 'default' });

let entry: string;
let source: string;

test.beforeAll(() => {
  const root = process.env.SSR_ROOT;
  if (root === undefined) throw new Error('SSR_ROOT not set');
  entry = join(root, 'ssr/src/entry-server.tsx');
  source = readFileSync(entry, 'utf8');
});

async function login(page: Page) {
  const { user } = test.info().project.metadata;
  await page.goto('/');
  await page.locator('input[name="login"]').fill(user.email);
  await page.locator('input[name="password"]').fill(user.password);
  await page.locator('button[type="submit"]').click();
  await expect(page.locator('[data-test-id="csr-identity"]')).toContainText(
    'Hostname',
  );
}

test('hydrates the authenticated HTML rendered by NGINX', async ({ page }) => {
  let original: ElementHandle;
  await page.route('**/src/main.tsx', async (route) => {
    await expect(page.locator('[data-test-id="ssr-identity"]')).toContainText(
      test.info().project.metadata.user.email,
    );
    original = await page
      .getByRole('button', { name: 'Sign out' })
      .elementHandle();
    await route.continue();
  });
  await login(page);
  // Clicking the original node fails if React replaced the server markup.
  await original!.click();
  await expect(page.locator('input[name="login"]')).toBeVisible();
  expect(await page.pageErrors()).toEqual([]);
});

test('reloads after fixing a failed build with the same renderer', async ({
  page,
}) => {
  await login(page);
  writeFileSync(entry, source + '\nexport const broken = ;');
  await expect(page.locator('vite-error-overlay')).toBeAttached();
  const reload = page.waitForEvent(
    'framenavigated',
    (frame) => frame === page.mainFrame(),
  );
  writeFileSync(entry, source);
  await reload;
  await expect(page.locator('vite-error-overlay')).not.toBeAttached();
  await expect(page.locator('[data-test-id="csr-identity"]')).toContainText(
    'Hostname',
  );
});

test('reloads when a missing server dependency is created', async ({
  page,
}) => {
  await login(page);
  writeFileSync(entry, "export { default } from './missing'");
  await expect(page.locator('vite-error-overlay')).toBeAttached();

  writeFileSync(
    join(dirname(entry), 'missing.tsx'),
    source.replace(
      'return renderToString(',
      "return '<!--recovered-->' + renderToString(",
    ),
  );
  await expect
    .poll(() => page.locator('#root').innerHTML())
    .toContain('<!--recovered-->');
  await expect(page.locator('vite-error-overlay')).not.toBeAttached();
});

test('reloads the latest renderer after single and rapid server-only edits', async ({
  page,
}) => {
  await login(page);
  // A comment identifies the server response without changing React's DOM.
  function edit(version: number) {
    writeFileSync(
      entry,
      source.replace(
        'return renderToString(',
        `return '<!--version-${version}-->' + renderToString(`,
      ),
    );
  }
  async function expectVersion(version: number) {
    await expect
      .poll(() => page.locator('#root').innerHTML())
      .toContain(`<!--version-${version}-->`);
    await expect(page.locator('[data-test-id="csr-identity"]')).toContainText(
      'Hostname',
    );
  }

  edit(1);
  await expectVersion(1);
  for (let i = 2; i <= 9; i++) {
    await setTimeout(12);
    edit(i);
  }
  await expectVersion(9);
  expect(await page.pageErrors()).toEqual([]);
});

test('reloads when a server-only re-export changes', async ({ page }) => {
  const dir = dirname(entry);
  const marker = join(dir, 'marker.ts');
  writeFileSync(
    join(dir, 'values.ts'),
    "export const first = '<!--first-->', second = '<!--second-->'",
  );
  writeFileSync(marker, "export { first as marker } from './values'");
  writeFileSync(
    entry,
    "import { marker } from './marker';\n" +
      source.replace(
        'return renderToString(',
        'return marker + renderToString(',
      ),
  );
  await login(page);
  expect(await page.locator('#root').innerHTML()).toContain('<!--first-->');

  writeFileSync(marker, "export { second as marker } from './values'");
  await expect
    .poll(() => page.locator('#root').innerHTML())
    .toContain('<!--second-->');
});

test('renders a standalone default function', async ({ page, context }) => {
  await login(page);
  await page.close();
  writeFileSync(entry, "export default ({ email }) => '<p>' + email + '</p>'");
  await expect
    .poll(async () => (await context.request.get('/')).text())
    .toContain(`<p>${test.info().project.metadata.user.email}</p>`);
});
