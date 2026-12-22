import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { hash } from 'node:crypto';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, test } from 'node:test';

describe('render', async () => {
  let bundles: string;
  let url: string;

  function compose(...args: string[]) {
    return execFileSync('docker', ['compose', ...args], {
      encoding: 'utf8',
      env: {
        ...process.env,
        COMPOSE_FILE: 'test-e2e/render/compose.yaml',
        COMPOSE_PROJECT_NAME: `visage-nginx-render-${process.pid}`,
        VISAGE_NGINX_BUNDLES: bundles,
      },
    });
  }

  before(() => {
    bundles = mkdtempSync(join(tmpdir(), 'visage-nginx-render'));
    chmodSync(bundles, 0o711);

    compose('up', '--build', '--wait');
    url = `http://${compose('port', 'edge', '8080').trim()}`;
  });

  after(() => {
    compose('down', '--volumes');

    if (bundles) rmSync(bundles, { recursive: true, force: true });
  });

  function publish(version: string) {
    const bundle = `() => '${version}'`;
    const id = hash('sha256', bundle).slice(0, 16);
    writeFileSync(join(bundles, `${id}.js`), bundle);
    writeFileSync(
      join(bundles, 'index.html'),
      `<meta name="visage-ssr" content="${id}">\n<!--ssr-identity-->\n<!--ssr-outlet-->`,
    );
  }

  async function request() {
    const response = await fetch(url);
    const [, , version] = (await response.text()).split('\n');
    return { status: response.status, version };
  }

  test('one worker renders different bundles selected by index.html', async () => {
    publish('v1');
    assert.deepEqual(await request(), { status: 200, version: 'v1' });

    publish('v2');
    assert.deepEqual(await request(), { status: 200, version: 'v2' });
  });
});
