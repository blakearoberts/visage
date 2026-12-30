import { spawn } from 'node:child_process';

import { expect, test as setup } from '@playwright/test';

setup('start SSR example', async ({ request }) => {
  const child = spawn(
    'npm',
    ['run', 'dev', '--workspace', '@blakearoberts/visage-example-ssr'],
    {
      detached: true,
      stdio: ['ignore', 'inherit', 'inherit'],
    },
  );
  child.unref();
  process.env.SSR_PID = String(child.pid);

  await expect(async () => {
    const response = await request.get('https://localhost:9004');
    expect(response.status()).toBe(401);
  }).toPass();
});
