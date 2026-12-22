import { hash } from 'node:crypto';
import { readdirSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { basename, isAbsolute, resolve } from 'node:path';

import {
  createBuilder,
  mergeConfig,
  normalizePath,
  type Plugin,
  type ResolvedConfig,
  type UserConfig,
  type ViteBuilder,
  type ViteDevServer,
} from 'vite';

export function ssrCacheDir({ cacheDir, root }: ResolvedConfig) {
  return resolve(cacheDir, 'visage/ssr', hash('sha256', root).slice(0, 16));
}

const SSRConfig: UserConfig = {
  builder: { sharedConfigBuild: true },
  environments: {
    client: { build: { outDir: 'dist/client' } },
    ssr: {
      keepProcessEnv: false,
      resolve: { noExternal: true },
      define: {
        // NGINX QuickJS omits the global Function constructor.
        'Function.prototype.bind': '(function () {}).bind',
      },
      build: {
        outDir: 'dist/server',
        copyPublicDir: false,
        rolldownOptions: {
          // QuickJS consumes the IIFE result directly.
          checks: { missingNameOptionForIifeExport: false },
          output: {
            entryFileNames: '[hash:16].js',
            hashCharacters: 'hex',
            format: 'iife',
            // Compression can discard the entire IIFE when the renderer is pure.
            minify: { compress: false },
          },
        },
      },
    },
  },
};

async function bundle(builder: ViteBuilder) {
  const result = await builder.build(builder.environments.ssr);
  if ('output' in result) {
    for (const file of result.output) {
      if (file.type === 'chunk' && file.isEntry) return file;
    }
  }
  throw new Error('Missing SSR entry chunk');
}

export function createSsrPlugin(): Plugin {
  const inputs = new Set<string>();
  const buildIds = new Set<string>();
  let builder: ViteBuilder;
  let outDir: string;
  let current: Promise<string> | undefined;
  let latest: string | null | undefined;
  let productionVersion: string;

  function track(id: string) {
    if (isAbsolute(id)) inputs.add(normalizePath(id.split('?')[0]));
  }

  function version(server: ViteDevServer): Promise<string> {
    if (current) return current;
    buildIds.clear();
    // Requests waiting on a superseded build follow the latest renderer.
    const pending: Promise<string> = bundle(builder)
      .then((entry) => {
        if (current !== pending) return version(server);
        inputs.clear();
        for (const id of buildIds) track(id);
        server.watcher.add([...inputs]);

        const next = basename(entry.fileName, '.js');
        if (next === latest) return latest;

        // Publish atomically before evicting the previous renderer.
        const temp = resolve(outDir, 'renderer.tmp');
        writeFileSync(temp, entry.code);
        renameSync(temp, resolve(outDir, entry.fileName));
        for (const name of readdirSync(outDir)) {
          if (name !== entry.fileName && /^[a-f0-9]{16}\.js$/.test(name)) {
            unlinkSync(resolve(outDir, name));
          }
        }
        latest = next;
        return latest;
      })
      .catch((error) => {
        if (current !== pending) return version(server);
        current = undefined;
        // Restoring the same renderer must still clear Vite's error overlay.
        latest = null;
        throw error;
      });
    current = pending;
    return pending;
  }

  return {
    name: 'visage:ssr',

    apply(config) {
      return Boolean(config.environments?.ssr?.input);
    },

    config(config, { command }) {
      if (command === 'build') return SSRConfig;
      const server = (config.server ??= {});
      // Chokidar otherwise drops subsequent saves within 50 ms.
      if (server.watch !== null) {
        server.watch ??= {};
        server.watch.awaitWriteFinish ??= {
          stabilityThreshold: 5,
          pollInterval: 5,
        };
      }
      if (server.ws === false || server.ws?.path) return;
      return { server: { ws: { path: '/@vite/ws' } } };
    },

    async configureServer(server) {
      outDir = ssrCacheDir(server.config);
      await mkdir(outDir, { recursive: true });
      builder = await createBuilder(
        mergeConfig(server.config.inlineConfig, {
          root: server.config.root,
          mode: server.config.mode,
          environments: { ssr: { build: { outDir, write: false } } },
          plugins: [
            {
              name: 'visage:ssr-dev',
              // A new dependency can change or fail before the build finishes.
              load: track,
              buildEnd() {
                // Include re-exports and modules handled by earlier loaders.
                for (const id of this.getModuleIds()) buildIds.add(id);
              },
            } satisfies Plugin,
          ],
        }),
      );
    },

    async buildApp(builder) {
      const entry = await bundle(builder);
      productionVersion = basename(entry.fileName, '.js');
      await builder.build(builder.environments.client);
    },
    transformIndexHtml: {
      order: 'pre',
      async handler(_, ctx) {
        if (ctx.path !== '/index.html') return;
        const content = ctx.server
          ? await version(ctx.server)
          : productionVersion;
        return [{ tag: 'meta', attrs: { name: 'visage-ssr', content } }];
      },
    },
    async hotUpdate({ type, file, modules, server }) {
      if (this.environment.name !== 'client') return;
      // An unresolved import only enters the module graph once the file exists.
      const retry = latest === null && type === 'create';
      if (!retry && !inputs.has(file)) return;
      current = undefined;
      // Shared modules use client HMR. Keep the page connected on build errors.
      if (!retry && modules.length) return;
      const previous = latest;
      const pending = version(server);
      const next = await pending;
      if (current !== pending || next === previous) return;
      server.ws.send({ type: 'full-reload' });
    },
  };
}
