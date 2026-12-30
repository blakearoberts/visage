import { randomBytes } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { basename, isAbsolute, join } from 'node:path';

import {
  createBuilder,
  mergeConfig,
  normalizePath,
  type Environment,
  type Plugin,
  type Rolldown,
  type ViteBuilder,
  type ViteDevServer,
  type WebSocketServer,
} from 'vite';

interface EdgeState {
  dir: string;
  builder: ViteBuilder;
  dependencies: Map<string, { generation: number; revision?: bigint }>;
  generation: number;
  published: { generation: number; version?: string };
  pending?: { version: Promise<string>; ws?: WebSocketServer };
  dirty: boolean;
}

async function build(state: EdgeState): Promise<string> {
  const { builder, dir, published } = state;
  const recovered = state.generation !== published.generation;

  // A save during a build supersedes its output, including a failure.
  let result;
  for (;;) {
    state.dirty = false;
    state.generation++;
    try {
      result = await builder.build(builder.environments.quickjs);
    } catch (error) {
      if (state.dirty) continue;
      state.pending = undefined;
      throw error;
    }
    if (!state.dirty) break;
  }

  const ws = state.pending?.ws;
  state.pending = undefined;
  const entry =
    'output' in result &&
    result.output.find(
      (file): file is Rolldown.OutputChunk =>
        file.type === 'chunk' && file.isEntry,
    );
  if (!entry) throw new Error('Missing SSR entry chunk');
  // A save can briefly truncate the entry before writing its new contents.
  if (!entry.exports.includes('default')) {
    if (published.version) return published.version;
    throw new Error('Missing SSR default export');
  }
  const version = basename(entry.fileName, '.js');
  const changed = version !== published.version;
  const file = join(dir, entry.fileName);
  if (!existsSync(file)) {
    mkdirSync(dir, { recursive: true });
    const temp = join(dir, `renderer-${process.pid}.tmp`);
    writeFileSync(temp, entry.code);
    renameSync(temp, file);
  }
  if (changed && published.version) {
    rmSync(join(dir, published.version + '.js'), { force: true });
  }

  state.published = { generation: state.generation, version };
  if (changed || recovered) ws?.send({ type: 'full-reload' });
  return version;
}

async function handleChange(
  server: ViteDevServer,
  state: EdgeState | undefined,
  { file, type }: { file: string; type: 'create' | 'update' | 'delete' },
): Promise<void> {
  if (!state) return;

  const { dependencies, generation, published } = state;
  const dependency = dependencies.get(file);
  // A newly created file can resolve a missing import before it is tracked.
  const retry = type === 'create' && generation !== published.generation;
  if (!retry && (!dependency || dependency.generation < published.generation)) {
    return;
  }

  // Raw and regular watcher events can describe the same save.
  if (dependency && type === 'update') {
    const current = statSync(file, {
      bigint: true,
      throwIfNoEntry: false,
    })?.ctimeNs;
    if (current === undefined || dependency.revision === current) {
      return;
    }
    dependency.revision = current;
  }

  state.dirty = true;
  if (state.pending?.ws) return;

  // Shared modules use client HMR and rebuild on the next HTML request.
  const { moduleGraph } = server.environments.client;
  if (!retry && moduleGraph.getModulesByFile(file)?.size) return;

  state.pending ??= { version: build(state) };
  state.pending.ws = server.ws;
  await state.pending.version;
}

export function createSsrPlugin(dir?: string): Plugin {
  const sessions = new WeakMap<Environment, EdgeState>();
  let productionVersion: string;

  return {
    name: 'visage:ssr',
    perEnvironmentStartEndDuringDev: true,

    apply(config) {
      return Boolean(config.environments?.quickjs?.input);
    },

    config(config, { command }) {
      if (command === 'serve') {
        if (config.server?.ws === false || config.server?.ws?.path) return;
        return { server: { ws: { path: '/@vite/ws' } } };
      }

      productionVersion = randomBytes(8).toString('hex');
      return {
        builder: { sharedConfigBuild: true },
        environments: {
          client: { build: { outDir: 'dist/client' } },
          quickjs: {
            keepProcessEnv: false,
            resolve: { noExternal: true },
            define: {
              // NGINX QuickJS omits the global Function constructor.
              'Function.prototype.bind': '(function () {}).bind',
            },
            build: {
              outDir: 'dist/edge',
              copyPublicDir: false,
              rolldownOptions: {
                // QuickJS consumes the IIFE result directly.
                checks: { missingNameOptionForIifeExport: false },
                output: {
                  entryFileNames: `${productionVersion}.js`,
                  format: 'iife',
                  // Compression can discard the entire IIFE when the renderer is pure.
                  minify: { compress: false },
                },
              },
            },
          },
        },
      };
    },

    configEnvironment(name, config, { command }) {
      if (command !== 'build' || name !== 'ssr' || config.build?.outDir) return;
      return { build: { outDir: 'dist/server' } };
    },

    async configureServer(server) {
      const { root, mode } = server.config;

      function track(id: string) {
        if (!isAbsolute(id)) return;
        const state = sessions.get(server.environments.quickjs);
        if (!state) return;
        const file = normalizePath(id.split('?')[0]);
        const dependency = state.dependencies.get(file);
        if (dependency) {
          dependency.generation = state.generation;
          return;
        }
        state.dependencies.set(file, { generation: state.generation });
        // Vite already watches the project root.
        if (!file.startsWith(root + '/')) server.watcher.add(file);
      }

      const builder = await createBuilder(
        mergeConfig(server.config.inlineConfig, {
          root,
          mode,
          environments: { quickjs: { build: { write: false } } },
          plugins: [
            {
              name: 'visage:ssr-dev',
              outputOptions(output) {
                output.entryFileNames = '[hash:16].js';
                output.hashCharacters = 'hex';
              },
              load: track,
              // Include modules supplied by an earlier loader.
              moduleParsed({ id }) {
                track(id);
              },
            } satisfies Plugin,
          ],
        }),
      );

      sessions.set(server.environments.quickjs, {
        dir: join(dir ?? root, '.visage/bundles/ssr'),
        builder,
        dependencies: new Map(),
        generation: 0,
        published: { generation: 0 },
        dirty: true,
      });

      // Chokidar throttles change events and can drop the final save.
      const { hmr, watch } = server.config.server;
      if (hmr !== false && !watch?.awaitWriteFinish) {
        server.watcher.on('raw', (_, path, details) => {
          handleChange(server, sessions.get(server.environments.quickjs), {
            file: normalizePath(details.watchedPath ?? path),
            type: 'update',
          }).catch((error) => {
            server.config.logger.error(error.message, { error });
          });
        });
      }
    },

    hotUpdate(event) {
      return handleChange(event.server, sessions.get(this.environment), event);
    },

    // Drain pending writes before Visage removes the mount in closeServer.
    async buildEnd() {
      await sessions.get(this.environment)?.pending?.version;
    },

    transformIndexHtml: {
      order: 'pre',
      async handler(_, ctx) {
        if (ctx.path !== '/index.html') return;
        const state =
          ctx.server && sessions.get(ctx.server.environments.quickjs);
        let content = state ? state.published.version : productionVersion;
        if (
          state &&
          (state.dirty ||
            state.published.generation !== state.generation ||
            !content ||
            (ctx.originalUrl === '/index.html?visage-retry' &&
              !existsSync(join(state.dir, content + '.js'))))
        ) {
          state.pending ??= { version: build(state) };
          content = await state.pending.version;
        }
        if (!content) throw new Error('Missing SSR renderer version');
        return [{ tag: 'meta', attrs: { name: 'visage-ssr', content } }];
      },
    },
  };
}
