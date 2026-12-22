import { defineConfig, type Project } from '@playwright/test';

process.env.NODE_OPTIONS = '--use-system-ca --use-bundled-ca';

function addExampleSpec(
  name: string,
  baseURL?: string,
): Project<unknown, unknown>[] {
  const setup = `${name}.setup`;
  const teardown = `${name}.teardown`;
  return [
    {
      name: setup,
      expect: { toPass: { timeout: 20_000, intervals: [200] } },
      testMatch: `${setup}.ts`,
      teardown,
    },
    {
      name: teardown,
      testMatch: `${teardown}.ts`,
    },
    ...(baseURL
      ? [
          {
            name,
            use: { baseURL },
            testMatch: `${name}.spec.ts`,
            dependencies: [setup],
          },
        ]
      : []),
  ] as const;
}

export default defineConfig({
  quiet: true,
  metadata: {
    user: { email: 'user@example.com', password: 'visage-password' },
  },
  reporter: [
    ['list'],
    ['./test-e2e/log-reporter.ts', { outputFile: 'test-results/logs.jsonl' }],
  ],
  testDir: 'test-e2e',
  fullyParallel: true,
  workers: process.env.CI === 'true' ? '100%' : undefined,
  expect: { toPass: { timeout: 10_000, intervals: [200] } },
  projects: [
    ...addExampleSpec('plugin', 'https://localhost:9001'),
    ...addExampleSpec('external-idp', 'https://localhost:9002'),
    ...addExampleSpec('server', 'https://localhost:9003'),
    ...addExampleSpec('ssr', 'https://localhost:9004'),
  ],
  use: {
    channel: process.env.CI === 'true' ? 'chrome' : undefined,
    trace: 'on-first-retry',
    actionTimeout: 5000,
    navigationTimeout: 5000,
  },
});
