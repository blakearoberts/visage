import type { Plugin, PluginOption } from 'vite';

import {
  formatComposeStatus,
  getComposeStatus,
  withComposeStatus,
} from './compose.ts';
import { resolveConfig, resolveOptions } from './config.ts';
import {
  createVisageMiddleware,
  createVisageUpgradeHandler,
} from './middleware.ts';
import { startVisageServer } from './server.ts';
import { createSsrPlugin, ssrCacheDir } from './ssr.ts';
import type { VisageOptions } from './types.ts';

export const visage = Object.assign(
  function visage(options: VisageOptions = {}): PluginOption {
    return [createVisagePlugin(options), createSsrPlugin()];
  },
  { ssr: createSsrPlugin },
);

function createVisagePlugin(options: VisageOptions): Plugin {
  const host = options.host?.toLowerCase() ?? 'localhost';
  const { port: clientPort = 9001 } = options;
  let stop: (() => Promise<void>) | undefined;
  const closeBundle = () => {
    const result = stop?.();
    stop = undefined;
    return result?.finally(() => process.off('SIGINT', closeBundle));
  };

  return {
    name: 'visage',
    apply: 'serve',

    config(config) {
      return {
        server: {
          // Configure Vite to only allow traffic from the intended host.
          allowedHosts: [host],
          // Overwrite the localhost default which may resolve to an IPv6
          // loopback. Docker Desktop (com.docker.backend), doesn't support IPv6
          // traffic translation to host loopback.
          host: '127.0.0.1',
          // Overwrite WebSocket configuration to use SSL unless WebSockets
          // have been disabled.
          ...(config.server?.ws !== false
            ? { ws: { protocol: 'wss', host, clientPort } }
            : {}),
        },
      };
    },

    configureServer(vite) {
      const resolvedOptions = resolveOptions({
        ...options,
        dir: options.dir ?? vite.config.root,
      });
      const edgeKey = resolvedOptions.secrets.VISAGE_EDGE_KEY;
      vite.middlewares.use(createVisageMiddleware(edgeKey));
      vite.httpServer?.prependListener(
        'upgrade',
        createVisageUpgradeHandler(edgeKey),
      );

      // Monkey patch Vite's listen to get the server's auto-resolved port.
      const listen = vite.listen.bind(vite);
      vite.listen = async (port, isRestart) => {
        const result = await listen(port, isRestart);
        const address = vite.httpServer?.address();
        if (!address || typeof address === 'string') {
          throw new Error('Failed to resolve port for Visage');
        }

        const config = resolveConfig({
          ...resolvedOptions,
          appPort: address.port,
          ssrDir: vite.config.environments.ssr?.input
            ? ssrCacheDir(vite.config)
            : undefined,
        });
        vite.resolvedUrls = {
          local: [
            new URL(`https://${config.app.host}:${config.app.port}`).href,
          ],
          network: [],
        };

        stop = withComposeStatus(
          config,
          await startVisageServer(config),
          vite.config,
        );
        vite.bindCLIShortcuts({
          customShortcuts: [
            {
              key: 's',
              description: 'show compose status',
              action: () =>
                getComposeStatus(config)
                  .then(formatComposeStatus)
                  .then(vite.config.logger.info),
            },
          ],
        });
        process.on('SIGINT', closeBundle);
        return result;
      };
    },

    closeBundle,
  };
}

export default visage;
