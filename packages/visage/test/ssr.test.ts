import assert from 'node:assert/strict';
import {
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { runInNewContext } from 'node:vm';

import {
  createBuilder,
  createServer,
  type HotPayload,
  type Plugin,
} from 'vite';

import { visage } from '../src/plugin.ts';

async function start(t: TestContext, plugin?: Plugin) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'visage-ssr-test-')));
  writeFileSync(join(root, 'entry-server.ts'), 'export default () => "hello"');
  const server = await createServer({
    root,
    configFile: false,
    logLevel: 'silent',
    server: { middlewareMode: true, ws: false, watch: null },
    optimizeDeps: { noDiscovery: true },
    environments: { quickjs: { input: './entry-server.ts' } },
    plugins: [visage.ssr(), plugin],
  });
  t.after(async () => {
    await server.close();
    rmSync(root, { recursive: true, force: true });
  });
  return server;
}

test('a save during SSR initialization does not send an HMR error', async (t) => {
  const errors: string[] = [];
  await start(t, {
    name: 'save-during-setup',
    enforce: 'pre',
    async configureServer(server) {
      const { quickjs } = server.environments;
      quickjs.hot.send = (payload: HotPayload | string) => {
        if (typeof payload !== 'string' && payload.type === 'error') {
          errors.push(payload.err.message);
        }
      };
      await new Promise<void>((resolve) => {
        server.config.server.hotUpdateEnvironments = async (_, hmr) => {
          await hmr(quickjs);
          resolve();
        };
        server.watcher.emit(
          'change',
          join(server.config.root, 'entry-server.ts'),
        );
      });
    },
  });
  assert.deepEqual(errors, []);
});

test('republishes an evicted bundle only on retry', async (t) => {
  const server = await start(t);
  const dir = join(server.config.root, '.visage/bundles/ssr');
  const original = await server.transformIndexHtml(
    '/index.html',
    '<head></head>',
  );
  const [file] = readdirSync(dir);
  rmSync(join(dir, file));

  assert.equal(
    await server.transformIndexHtml('/index.html', '<head></head>'),
    original,
  );
  assert.deepEqual(readdirSync(dir), []);
  assert.equal(
    await server.transformIndexHtml(
      '/index.html',
      '<head></head>',
      '/index.html?visage-retry',
    ),
    original,
  );
  assert.deepEqual(readdirSync(dir), [file]);
});

test(
  'reloads when an untracked dependency is created after a failed build',
  { timeout: 5000 },
  async (t) => {
    const server = await start(t);
    const root = server.config.root;
    writeFileSync(
      join(root, 'entry-server.ts'),
      "export { default } from './missing'",
    );
    await assert.rejects(
      server.transformIndexHtml('/index.html', '<head></head>'),
      /missing/,
    );

    const file = join(root, 'missing.ts');
    writeFileSync(file, 'export default () => "hello"');
    const messages: string[] = [];
    server.ws.send = (payload: HotPayload | string) => {
      if (typeof payload !== 'string') messages.push(payload.type);
    };
    await new Promise<void>((resolve) => {
      server.config.server.hotUpdateEnvironments = async () => resolve();
      server.watcher.emit('add', file);
    });
    assert.deepEqual(messages, ['full-reload']);
    assert.equal(readdirSync(join(root, '.visage/bundles/ssr')).length, 1);
  },
);

test('reloads when a server-only re-export changes', async (t) => {
  const server = await start(t);
  const root = server.config.root;
  const serverFile = join(root, 'server.ts');
  writeFileSync(
    join(root, 'server-values.ts'),
    'export const first = 1, second = 2',
  );
  writeFileSync(serverFile, "export { first as value } from './server-values'");
  writeFileSync(
    join(root, 'entry-server.ts'),
    "import { value } from './server'; export default () => value",
  );
  await server.transformIndexHtml('/index.html', '<head></head>');

  const send = t.mock.method(server.ws, 'send');
  writeFileSync(
    serverFile,
    "export { second as value } from './server-values'",
  );
  server.watcher.emit('raw', 'change', serverFile, {});
  await server.transformIndexHtml('/index.html', '<head></head>');

  assert.equal(send.mock.callCount(), 1);
  assert.deepEqual(send.mock.calls[0].arguments, [{ type: 'full-reload' }]);
  const dir = join(root, '.visage/bundles/ssr');
  const [file] = readdirSync(dir);
  const render = runInNewContext(readFileSync(join(dir, file), 'utf8'));
  assert.equal(render(), 2);
});

test('reloads once when overlapping saves restore the same bundle during an HTML retry', async (t) => {
  let retry = false;
  const server = await start(t, {
    name: 'save-during-retry',
    apply: 'build',
    generateBundle() {
      if (!retry) return;
      retry = false;
      writeFileSync(dependency, originalSource);
      server.watcher.emit('raw', 'change', dependency, {});
      server.watcher.emit('raw', 'change', entry, {});
    },
  });
  const entry = join(server.config.root, 'entry-server.ts');
  const dependency = join(server.config.root, 'dependency.ts');
  const originalSource = 'export default () => "hello"';
  writeFileSync(entry, "export { default } from './dependency'");
  writeFileSync(dependency, originalSource);
  const original = await server.transformIndexHtml(
    '/index.html',
    '<head></head>',
  );
  const dir = join(server.config.root, '.visage/bundles/ssr');
  const files = readdirSync(dir);
  const messages: string[] = [];
  writeFileSync(dependency, 'export default ;');
  await new Promise<void>((resolve) => {
    server.ws.send = (payload: HotPayload | string) => {
      if (typeof payload !== 'string') messages.push(payload.type);
    };
    server.config.logger.error = () => resolve();
    server.watcher.emit('raw', 'change', dependency, {});
  });
  writeFileSync(dependency, 'export default () => "superseded"');
  retry = true;
  assert.equal(
    await server.transformIndexHtml('/index.html', '<head></head>'),
    original,
  );
  assert.deepEqual(messages, ['full-reload']);
  assert.deepEqual(readdirSync(dir), files);
});

test('builds all environments and selects the QuickJS entry for client HTML', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'visage-ssr-test-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  writeFileSync(join(root, 'index.html'), '<head></head>');
  writeFileSync(join(root, 'edge.ts'), 'export default () => "edge"');
  writeFileSync(join(root, 'server.ts'), 'export default () => "server"');

  const builder = await createBuilder({
    root,
    configFile: false,
    logLevel: 'silent',
    environments: {
      client: {},
      quickjs: { input: './edge.ts' },
      ssr: { input: './server.ts' },
    },
    plugins: [visage.ssr()],
  });
  await builder.buildApp();

  const dist = join(root, 'dist');
  assert.equal(readdirSync(join(dist, 'server')).length, 1);
  const [bundle] = readdirSync(join(dist, 'edge'));
  const html = readFileSync(join(dist, 'client/index.html'), 'utf8');
  const version = html.match(
    /<meta name="visage-ssr" content="([a-f0-9]{16})"/,
  )?.[1];
  assert.equal(bundle, `${version}.js`);
});
