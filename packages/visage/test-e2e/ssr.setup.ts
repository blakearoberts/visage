import { spawn } from 'node:child_process';
import { cpSync, mkdtempSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { expect, test as setup } from '@playwright/test';

setup('start SSR example', async ({ request }) => {
  const repo = join(import.meta.dirname, '../../..');
  const root = mkdtempSync(join(tmpdir(), 'visage-ssr-'));
  process.env.SSR_ROOT = root;
  const cwd = join(root, 'ssr');
  for (const file of ['index.html', 'package.json', 'vite.config.ts', 'src']) {
    cpSync(join(repo, 'examples/ssr', file), join(cwd, file), {
      recursive: true,
    });
  }
  symlinkSync(join(repo, 'node_modules'), join(root, 'node_modules'), 'dir');

  const child = spawn('npm', ['run', 'dev'], {
    cwd,
    detached: true,
    stdio: ['ignore', 'inherit', 'inherit'],
  });
  child.unref();
  process.env.SSR_PID = String(child.pid);

  await expect(async () => {
    const response = await request.get('https://localhost:9004');
    expect(response.status()).toBe(401);
  }).toPass();
});
