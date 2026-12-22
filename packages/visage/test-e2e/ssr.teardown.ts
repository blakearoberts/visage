import { spawnSync } from 'node:child_process';
import { rmSync } from 'node:fs';

import { expect, test as teardown } from '@playwright/test';

teardown('stop SSR example', async () => {
  const root = process.env.SSR_ROOT;
  if (root === undefined) throw new Error('SSR_ROOT not set');
  const str = process.env.SSR_PID;
  if (str === undefined) throw new Error('SSR_PID not set');
  const pid = Number.parseInt(str);
  if (isNaN(pid)) throw new Error('SSR_PID not a number');
  try {
    process.kill(-pid, 'SIGINT');
  } catch {}

  await expect(() => {
    const containers = spawnSync(
      'docker',
      [
        'compose',
        '--project-name=blakearoberts-visage-example-ssr-visage',
        'ps',
        '--format={{.Name}}',
      ],
      { encoding: 'utf8' },
    )
      .stdout.split(/\r?\n/)
      .filter(Boolean);
    expect(containers).toHaveLength(0);
  }).toPass();

  try {
    process.kill(-pid, 'SIGTERM');
  } catch {}
  rmSync(root, { recursive: true, force: true });
});
