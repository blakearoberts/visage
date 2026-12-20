import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { join } from 'node:path';
import { test } from 'node:test';

test('one worker loads different bundles and calls their exports', (t) => {
  const bundles = join(import.meta.dirname, '..', 'dist', 'test-e2e', 'loader');

  function compose(...args: string[]) {
    return execFileSync('docker', ['compose', ...args], {
      encoding: 'utf8',
      env: {
        ...process.env,
        COMPOSE_FILE: 'test-e2e/loader.yaml',
        COMPOSE_PROJECT_NAME: `visage-nginx-loader-${process.pid}`,
      },
    });
  }

  t.before(() => {
    rmSync(bundles, { recursive: true, force: true });
    mkdirSync(bundles, { recursive: true });

    const handler = readFileSync(
      join(import.meta.dirname, 'handler.ts'),
      'utf8',
    );
    writeFileSync(join(bundles, 'handler.js'), stripTypeScriptTypes(handler));

    compose('up', '--build', '--wait');
  });

  t.after(() => {
    compose('down', '--volumes');
  });

  function publish(version: string) {
    writeFileSync(
      join(bundles, `${version}.js`),
      `({ version: () => '${version}' })`,
    );
  }

  function request(version: string) {
    return compose(
      'exec',
      '-T',
      'edge',
      'curl',
      '-fsS',
      'http://localhost/loader?version=' + version,
    );
  }

  const a = '1111111111111111';
  const b = '2222222222222222';

  publish(a);
  const first = request(a);
  const [pid] = first.split(' ');
  assert.match(pid, /^\d+$/);
  assert.equal(first, `${pid} ${a}`);

  publish(b);
  assert.equal(request(b), `${pid} ${b}`);
  assert.equal(request(a), `${pid} ${a}`);
});
