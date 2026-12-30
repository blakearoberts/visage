import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout } from 'node:timers/promises';

import { expect, test, type ElementHandle, type Page } from '@playwright/test';

// Editing the renderer also reloads any open hydration test.
test.describe.configure({ mode: 'default' });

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

test('reloads the latest NGINX markup after rapid server-only edits', async ({
  page,
}) => {
  const entry = join(
    import.meta.dirname,
    '../../../examples/ssr/src/entry-server.tsx',
  );
  const source = readFileSync(entry, 'utf8');
  await login(page);

  try {
    // Exercise the real watcher with saves closer together than its throttle.
    for (let i = 1; i <= 8; i++) {
      writeFileSync(
        entry,
        source.replace(
          'return renderToString(',
          `return '<!--version-${i}-->' + renderToString(`,
        ),
      );
      if (i < 8) await setTimeout(12);
    }

    await expect
      .poll(() => page.locator('#root').innerHTML(), { intervals: [50] })
      .toContain('<!--version-8-->');
    await expect(page.locator('[data-test-id="csr-identity"]')).toContainText(
      'Hostname',
    );
    expect(await page.pageErrors()).toEqual([]);
  } finally {
    writeFileSync(entry, source);
  }
});
