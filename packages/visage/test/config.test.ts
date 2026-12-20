import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test, type TestContext } from 'node:test';

import {
  resolveConfig,
  resolveOptions,
  VisageEdgeKeyHeader,
  type VisageConfig,
} from '../src/config.ts';
import type { VisageOptions } from '../src/types.ts';

function tempCache(t: TestContext) {
  const cache = mkdtempSync(join(tmpdir(), 'visage-config-test-'));
  writeFileSync(
    join(cache, 'package.json'),
    JSON.stringify({ name: 'test-app' }),
  );
  t.after(() => rmSync(cache, { recursive: true, force: true }));
  return cache;
}

function resolveForTest(
  t: TestContext,
  options: VisageOptions = {},
): { cache: string; config: VisageConfig } {
  const dir = tempCache(t);
  return {
    cache: join(options.dir ?? dir, '.visage'),
    config: resolveConfig({
      ...resolveOptions({
        dir,
        host: 'app.local.test',
        port: 9443,
        ...options,
      }),
      appPort: 6173,
    }),
  };
}

test('resolveConfig isolates services and adds explicit shared networks', (t) => {
  const { config } = resolveForTest(t, {
    dex: {},
    telemetry: {},
    services: {
      nginx: { networks: ['edge'] },
      otelcol: {
        networks: ['grafana'],
        environment: { OTEL_EXPORTER_OTLP_ENDPOINT: 'grafana:4317' },
      },
      grafana: { image: 'example/grafana' },
      api: { image: 'example/api', networks: ['backend', 'backend'] },
      db: { image: 'example/db', networks: ['backend'], upstream: false },
      isolated: { image: 'example/isolated' },
    },
  });

  assert.deepEqual(config.services.api.networks, ['api', 'backend']);
  assert.deepEqual(config.services.db.networks, ['db', 'backend']);
  assert.deepEqual(config.services.isolated.networks, ['isolated']);
  assert.deepEqual(config.services.otelcol.networks, ['otelcol', 'grafana']);
  assert.deepEqual(config.services.grafana.networks, ['grafana']);
  assert.deepEqual(config.services.nginx.networks, ['nginx', 'edge']);
});

test('resolveConfig preserves network modes without network memberships', (t) => {
  const { config } = resolveForTest(t, {
    dex: {},
    services: {
      offline: {
        image: 'example/offline',
        network_mode: 'none',
        networks: ['backend'],
        upstream: false,
      },
      sidecar: {
        image: 'example/sidecar',
        network_mode: 'service:nginx',
        upstream: false,
      },
    },
  });

  for (const [name, mode] of Object.entries({
    offline: 'none',
    sidecar: 'service:nginx',
    dex: 'service:nginx',
    oauth2_proxy: 'service:nginx',
    vite_loopback: 'host',
  })) {
    assert.equal(config.services[name].networks, undefined);
    assert.equal(config.services[name].network_mode, mode);
  }
});

test('resolveConfig enables the managed OpenTelemetry Collector', (t) => {
  const { config } = resolveForTest(t, { telemetry: {} });

  assert.equal(config.telemetry, true);
  assert.deepEqual(config.services.nginx.depends_on, ['otelcol']);
  for (const name of ['nginx', 'oauth2_proxy', 'dex', 'otelcol']) {
    assert.deepEqual(config.services[name].logging, {
      driver: 'fluentd',
      options: {
        'fluentd-address': '127.0.0.1:24224',
        'fluentd-async': 'true',
        'cache-disabled': 'true',
        tag: `test-app/${name}|{{.ImageName}}`,
      },
    });
  }
  assert.equal(config.services.otelcol.depends_on, undefined);
  assert.equal(config.services.otelcol.network_mode, undefined);
  assert.deepEqual(config.services.otelcol.environment, {
    OTEL_EXPORTER_OTLP_ENDPOINT: 'host.docker.internal:4317',
  });
  assert.ok(config.services.otelcol.upstream);
  assert.equal(config.services.otelcol.upstream.host, 'otelcol');
  assert.equal(config.services.otelcol.upstream.port, 4318);
  assert.deepEqual(Object.keys(config.services.otelcol.upstream.locations), [
    '/t/',
    '= /t',
  ]);
  assert.deepEqual(
    config.services.otelcol.upstream.locations['= /t'],
    config.services.otelcol.upstream.locations['/t/'],
  );
  assert.deepEqual(config.services.otelcol.upstream.locations['/t/'].auth, {
    enabled: true,
    exchange: false,
    forward: false,
  });
  assert.deepEqual(
    config.services.otelcol.upstream.locations['/t/'].directives,
    {
      proxy_connect_timeout: ['5s'],
      proxy_read_timeout: ['5s'],
      proxy_send_timeout: ['5s'],
      rewrite: ['^/t(?:/(.*))?$ /$1 break'],
    },
  );
});

test('resolveConfig defaults to read-only filesystems unless secrets are required', (t) => {
  const { config } = resolveForTest(t, {
    dex: {},
    services: { api: { image: 'example/api' } },
  });
  assert.equal(config.services.api.read_only, true);
  assert.equal(config.services.vite_loopback.read_only, true);
  assert.equal(config.services.dex.read_only, false);
  assert.equal(config.services.nginx.read_only, false);
  assert.equal(config.services.oauth2_proxy.read_only, false);
});

test('resolveConfig adds custom secrets without replacing generated secrets', (t) => {
  const { config } = resolveForTest(t, {
    dex: {},
    services: {
      api: { image: 'example/api', secrets: ['API_TOKEN'] },
      dex: { secrets: ['DEX_TOKEN'] },
      nginx: { secrets: ['NGINX_TOKEN'] },
      oauth2_proxy: {
        secrets: ['PROXY_TOKEN'],
      },
    },
  });
  assert.deepEqual(config.services.api.secrets, ['API_TOKEN']);
  assert.equal(config.services.api.read_only, false);
  assert.deepEqual(config.services.dex.secrets, [
    'VISAGE_IDP_LOCALHOST_APP_CLIENT_SECRET',
    'DEX_TOKEN',
  ]);
  assert.equal(config.services.dex.read_only, false);
  assert.deepEqual(config.services.nginx.secrets, [
    'VISAGE_IDP_LOCALHOST_APP_CLIENT_SECRET',
    'VISAGE_EDGE_KEY',
    'NGINX_TOKEN',
  ]);
  assert.deepEqual(config.services.oauth2_proxy.secrets, [
    'VISAGE_IDP_LOCALHOST_APP_CLIENT_SECRET',
    'OAUTH2_PROXY_COOKIE_SECRET',
    'PROXY_TOKEN',
  ]);
});

test('resolveConfig preserves container security overrides', (t) => {
  const { config } = resolveForTest(t, {
    dex: {},
    services: {
      nginx: {
        user: '1234:1234',
        cap_add: [],
      },
      api: {
        image: 'example/api',
        security_opt: [],
        cap_drop: [],
        cap_add: ['NET_BIND_SERVICE'],
        read_only: false,
      },
    },
  });
  assert.equal(config.services.nginx.user, '1234:1234');
  assert.deepEqual(config.services.nginx.cap_add, []);
  assert.deepEqual(config.services.api.security_opt, []);
  assert.deepEqual(config.services.api.cap_drop, []);
  assert.deepEqual(config.services.api.cap_add, ['NET_BIND_SERVICE']);
  assert.equal(config.services.api.read_only, false);
});

test('resolveConfig replaces managed mounts by target and preserves other defaults', (t) => {
  const { config } = resolveForTest(t, {
    dex: {},
    services: { nginx: { mounts: { '/var/cache/nginx': { mode: 0o700 } } } },
  });
  assert.deepEqual(config.services.nginx.volumes, [
    {
      type: 'bind',
      target: '/etc/ssl/certs/visage.pem',
      source: join(config.cache, 'nginx/certs/ca.crt'),
      read_only: true,
    },
    {
      type: 'bind',
      target: '/etc/nginx/certs',
      source: join(config.cache, 'nginx/certs'),
      read_only: true,
    },
    {
      type: 'bind',
      target: '/etc/nginx/nginx.conf',
      source: join(config.cache, 'nginx/nginx.conf'),
      read_only: true,
    },
    {
      type: 'tmpfs',
      target: '/etc/nginx/http.d',
      tmpfs: { mode: 0o1777 },
      read_only: undefined,
    },
    {
      type: 'tmpfs',
      target: '/var/cache/nginx',
      tmpfs: { mode: 0o700 },
      read_only: undefined,
    },
  ]);
});

test('resolveConfig preserves loopback service overrides', (t) => {
  const service = { image: 'custom/socat', command: ['custom'], profiles: [] };
  const { config } = resolveForTest(t, {
    services: { vite_loopback: service },
  });
  assert.equal(config.services.vite_loopback.image, service.image);
  assert.deepEqual(config.services.vite_loopback.command, service.command);
  assert.deepEqual(config.services.vite_loopback.profiles, service.profiles);
});

test('resolveConfig uses each bound port without changing resolved options', (t) => {
  const options = resolveOptions({ dir: tempCache(t) });
  const before = structuredClone(options);
  for (const appPort of [6176, 6177]) {
    const config = resolveConfig({ ...options, appPort });
    assert.equal(config.app.upstream.port, appPort);
    assert.deepEqual(config.secrets, options.secrets);
    assert.equal(config.app.upstream.host, 'host.docker.internal');
    assert.deepEqual(Object.keys(config.app.upstream.locations), ['/']);
    assert.equal(
      config.services.vite_loopback.command,
      `tcp-listen:${appPort},fork,bind=host.docker.internal ` +
        `tcp-connect:127.0.0.1:${appPort}`,
    );
  }
  assert.equal(options.remotes.vite, undefined);
  assert.deepEqual(options, before);
});

test('resolveConfig applies upstream defaults', (t) => {
  const { config } = resolveForTest(t, {
    remotes: {
      api: {},
      plain: { scheme: 'http' },
    },
  });

  assert.equal(config.remotes.api.host, 'api');
  assert.equal(config.remotes.api.scheme, 'https');
  assert.equal(config.remotes.api.port, 443);
  assert.equal(config.remotes.plain.host, 'plain');
  assert.equal(config.remotes.plain.scheme, 'http');
  assert.equal(config.remotes.plain.port, 80);
});

test('resolveConfig applies upstream headers to every location', (t) => {
  const { config } = resolveForTest(t, {
    remotes: {
      api: {
        headers: {
          Host: 'api.internal',
          'X-Service': 'api',
          'X-Scope': 'upstream',
        },
        prefix: '',
        locations: {
          '/': false,
          '/api/': {},
          '/admin/': {
            headers: {
              'X-Scope': 'admin',
            },
          },
        },
      },
    },
  });

  assert.equal(
    config.remotes.api.locations['/api/'].headers.Host,
    'api.internal',
  );
  assert.equal(
    config.remotes.api.locations['/api/'].headers['X-Service'],
    'api',
  );
  assert.equal(
    config.remotes.api.locations['/api/'].headers['X-Scope'],
    'upstream',
  );
  assert.equal(
    config.remotes.api.locations['/admin/'].headers['X-Service'],
    'api',
  );
  assert.equal(
    config.remotes.api.locations['/admin/'].headers['X-Scope'],
    'admin',
  );
});

test('resolveConfig derives upstreams from services', (t) => {
  const { config } = resolveForTest(t, {
    services: {
      api: {
        image: 'example/api:test',
        upstream: {
          host: 'api.local.test',
          port: 9000,
          prefix: '',
          locations: { '/': false, '/api/': { auth: { forward: 'access' } } },
        },
      },
      whoami: {
        image: 'traefik/whoami',
      },
      secure: {
        image: 'example/secure:test',
        upstream: {
          scheme: 'https',
        },
      },
    },
  });

  const apiUpstream = config.services.api.upstream;
  assert.ok(apiUpstream);
  assert.equal(apiUpstream.host, 'api.local.test');
  assert.equal(apiUpstream.scheme, 'http');
  assert.equal(apiUpstream.port, 9000);
  assert.ok(config.services.whoami.upstream);
  assert.equal(config.services.whoami.upstream.host, 'whoami');
  assert.equal(config.services.whoami.upstream.scheme, 'http');
  assert.equal(config.services.whoami.upstream.port, 80);
  assert.ok(config.services.secure.upstream);
  assert.equal(config.services.secure.upstream.host, 'secure');
  assert.equal(config.services.secure.upstream.scheme, 'https');
  assert.equal(config.services.secure.upstream.port, 443);
});

test('resolveConfig skips automatic upstreams disabled by service configuration', (t) => {
  const { config } = resolveForTest(t, {
    services: { worker: { image: 'example/worker', upstream: false } },
  });

  assert.equal(config.services.worker.upstream, undefined);
  assert.equal(config.services.nginx.upstream, undefined);
  assert.equal(config.services.vite_loopback.upstream, undefined);
  assert.equal(config.services.worker.image, 'example/worker');
  assert.equal(config.services.worker.restart, undefined);
});

test('resolveConfig rejects public hostnames that match service names', (t) => {
  const cases: VisageOptions[] = [
    { host: 'nginx' },
    { services: { api: { host: 'api' } } },
    { services: { API: {}, reports: { host: 'api' } } },
  ];
  for (const options of cases) {
    assert.throws(() => resolveForTest(t, options), {
      message: 'Public hostnames and service names must be distinct',
    });
  }
});

test('resolveConfig rejects remotes sharing a service name even when its upstream is disabled', (t) => {
  for (const upstream of [undefined, false, {}] as const) {
    assert.throws(
      () =>
        resolveForTest(t, {
          services: { api: { image: 'example/api', upstream } },
          remotes: { api: { host: 'api.example.test' } },
        }),
      { message: 'Remote and service names must be distinct' },
    );
  }
});

test('resolveConfig rejects collisions with built-in services and remotes', (t) => {
  for (const name of ['dex', 'oauth2_proxy', 'nginx', 'otelcol']) {
    assert.throws(
      () =>
        resolveForTest(t, {
          telemetry: true,
          remotes: { [name]: {} },
        }),
      { message: 'Remote and service names must be distinct' },
    );
  }
  assert.throws(
    () =>
      resolveForTest(t, {
        client: { issuer: 'https://idp.example.test' },
        services: { idp: { image: 'example/idp' } },
      }),
    { message: 'Remote and service names must be distinct' },
  );
});

test('resolveConfig preserves collector routes with partial upstream overrides', (t) => {
  for (const upstream of [
    undefined,
    {},
    { directives: { expires: 'off' } },
  ] as const) {
    const { config } = resolveForTest(t, {
      telemetry: true,
      services: { otelcol: { upstream } },
    });
    const collector = config.services.otelcol.upstream;
    assert.ok(collector);
    assert.equal(collector.port, 4318);
    assert.deepEqual(collector.locations['/t/'].directives.rewrite, [
      '^/t(?:/(.*))?$ /$1 break',
    ]);
  }
});

test('resolveConfig strips the configured collector prefix', (t) => {
  const { config } = resolveForTest(t, {
    telemetry: true,
    services: { otelcol: { upstream: { prefix: '/otlp.v1/' } } },
  });
  const collector = config.services.otelcol.upstream;
  assert.ok(collector);
  assert.deepEqual(collector.locations['/otlp.v1/'].directives.rewrite, [
    '^/otlp\\.v1(?:/(.*))?$ /$1 break',
  ]);
});

test('resolveConfig uses the Dex listener for token and JWKS requests', (t) => {
  const { config } = resolveForTest(t, {
    services: { dex: { upstream: { host: '127.0.0.2', port: 5558 } } },
  });
  assert.equal(config.dex?.web.http, '127.0.0.2:5558');
  assert.equal(config.app.client.token, 'http://127.0.0.2:5558/token');
  assert.equal(config.app.client.jwks, 'http://127.0.0.2:5558/keys');
});

test('resolveConfig preserves built-in routes when only the port changes', (t) => {
  const { config } = resolveForTest(t, {
    services: {
      dex: { upstream: { port: 5558 } },
      oauth2_proxy: { upstream: { port: 4182 } },
    },
  });
  const dex = config.services.dex.upstream;
  assert.ok(dex);
  assert.equal(dex.host, '127.0.0.1');
  assert.equal(dex.port, 5558);
  assert.deepEqual(Object.keys(dex.locations), [
    '/',
    '= /token',
    '= /userinfo',
  ]);
  const proxy = config.services.oauth2_proxy.upstream;
  assert.ok(proxy);
  assert.equal(proxy.host, '127.0.0.1');
  assert.equal(proxy.port, 4182);
  assert.deepEqual(proxy.locations, {});
});

test('resolveConfig uses service upstream configuration for custom and built-in services', (t) => {
  for (const name of ['api', 'dex', 'oauth2_proxy']) {
    const { config } = resolveForTest(t, {
      services: {
        [name]: {
          upstream: {
            host: 'service.internal',
            headers: { 'X-Example': 'value' },
            port: 8080,
            prefix: '',
            locations: { '/': false, '/custom/': { auth: { enabled: false } } },
          },
        },
      },
    });
    assert.ok(config.services[name].upstream);
    const upstream = config.services[name].upstream;
    assert.equal(upstream.host, 'service.internal');
    assert.equal(upstream.port, 8080);
    assert.equal(upstream.scheme, 'http');
    assert.deepEqual(Object.keys(upstream.locations), ['/custom/']);
    assert.equal(upstream.locations['/custom/'].auth.enabled, false);
    assert.equal(upstream.locations['/custom/'].headers['X-Example'], 'value');
  }
});

test('resolveConfig derives service forwarding and WebSocket settings after location overrides', (t) => {
  const { config } = resolveForTest(t, {
    services: {
      api: {
        image: 'example/api',
        upstream: {
          port: 8080,
          auth: { forward: 'access' },
          ws: true,
          headers: { 'X-Service': 'api', 'X-Layer': 'service' },
          directives: { proxy_connect_timeout: '20s' },
          prefix: '',
          locations: {
            '/': false,
            '/api/': {
              auth: { forward: false },
              ws: false,
              headers: { 'X-Layer': 'route', 'X-Route': 'api' },
              directives: { proxy_send_timeout: '30s' },
            },
          },
        },
      },
    },
  });
  const api = config.services.api.upstream;
  assert.ok(api);
  assert.equal(api.host, 'api');
  assert.equal(api.port, 8080);
  assert.equal(api.scheme, 'http');
  const route = api.locations['/api/'];
  assert.deepEqual(route.auth, {
    enabled: true,
    exchange: false,
    forward: false,
  });
  assert.equal(route.headers.Authorization, '""');
  assert.equal(route.headers.Connection, undefined);
  assert.equal(route.headers.Upgrade, undefined);
  assert.equal(route.headers['X-Service'], 'api');
  assert.equal(route.headers['X-Layer'], 'route');
  assert.equal(route.headers['X-Route'], 'api');
  assert.equal(route.directives.proxy_http_version, undefined);
  assert.deepEqual(route.directives.proxy_connect_timeout, ['20s']);
  assert.deepEqual(route.directives.proxy_read_timeout, ['5s']);
  assert.deepEqual(route.directives.proxy_send_timeout, ['30s']);
});

test('resolveConfig inherits upstream proxy policy and permits location overrides', (t) => {
  const { config } = resolveForTest(t, {
    remotes: {
      api: {
        auth: { forward: true },
        csrf: false,
        ws: true,
        directives: { proxy_read_timeout: '20s' },
        prefix: '',
        locations: {
          '/': false,
          '/api/': {},
          '/public/': {
            auth: { enabled: false, forward: false },
            csrf: true,
            ws: false,
            directives: { proxy_read_timeout: '10s' },
          },
        },
      },
    },
  });

  const api = config.remotes.api.locations['/api/'];
  assert.deepEqual(api.auth, {
    enabled: true,
    exchange: false,
    forward: 'access',
  });
  assert.equal(api.csrf, false);
  assert.equal(api.ws, true);
  assert.equal(api.headers.Authorization, '$visage_authorization');
  assert.equal(api.headers.Upgrade, '$http_upgrade');
  assert.deepEqual(api.directives.proxy_read_timeout, ['20s']);

  const publicRoute = config.remotes.api.locations['/public/'];
  assert.deepEqual(publicRoute.auth, {
    enabled: false,
    exchange: false,
    forward: false,
  });
  assert.equal(publicRoute.csrf, true);
  assert.equal(publicRoute.ws, false);
  assert.equal(publicRoute.headers.Authorization, '""');
  assert.equal(publicRoute.headers.Upgrade, undefined);
  assert.deepEqual(publicRoute.directives.proxy_read_timeout, ['10s']);
});

test('resolveConfig gives the application root its identity and WebSocket defaults', (t) => {
  const { config } = resolveForTest(t);
  const upstream = config.app.upstream;
  const root = upstream.locations['/'];
  assert.equal(upstream.host, 'host.docker.internal');
  assert.equal(upstream.scheme, 'http');
  assert.equal(upstream.port, 6173);
  assert.deepEqual(Object.keys(upstream.locations), ['/']);
  assert.deepEqual(root.auth, {
    enabled: true,
    exchange: false,
    forward: false,
  });
  assert.equal(root.csrf, true);
  assert.equal(root.ws, true);
  assert.equal(root.headers.Authorization, '""');
  assert.equal(root.headers.Host, 'app.local.test:9443');
  assert.equal(root.headers['X-Auth-Request-User'], '$visage_user');
  assert.equal(root.headers['X-Auth-Request-Email'], '""');
  assert.equal(root.headers[VisageEdgeKeyHeader], '$edge_key');
  assert.equal(root.headers.Upgrade, '$http_upgrade');
  assert.equal(root.headers.Connection, '$connection_upgrade');
  assert.deepEqual(root.directives.proxy_http_version, ['1.1']);
  assert.deepEqual(root.directives.proxy_read_timeout, ['1h']);
  assert.equal(config.remotes.app, undefined);
  assert.equal(config.remotes.vite, undefined);
});

test('resolveConfig treats true locations as default policies and omits false locations', (t) => {
  const upstream = {
    ws: true,
    headers: { 'X-Example': 'value' },
    prefix: '',
    locations: {
      '/': false,
      '/enabled/': true,
      '/object/': {},
      '/disabled/': false,
    },
  };
  const { config } = resolveForTest(t, {
    services: { api: { upstream } },
    remotes: { remote: upstream },
  });
  assert.ok(config.services.api.upstream);
  for (const resolved of [
    config.services.api.upstream,
    config.remotes.remote,
  ]) {
    assert.deepEqual(
      resolved.locations['/enabled/'],
      resolved.locations['/object/'],
    );
    assert.equal(resolved.locations['/enabled/'].ws, true);
    assert.equal(resolved.locations['/enabled/'].headers['X-Example'], 'value');
    assert.equal(resolved.locations['/disabled/'], undefined);
  }
});

test('resolveConfig mounts no routes for explicit empty service locations', (t) => {
  const { config } = resolveForTest(t, {
    services: { api: { image: 'example/api', upstream: { locations: {} } } },
  });
  assert.ok(config.services.api.upstream);
  assert.deepEqual(config.services.api.upstream.locations, {});
});

test('resolveConfig applies WebSocket proxy policy and explicit overrides', (t) => {
  const { config } = resolveForTest(t, {
    remotes: {
      api: {
        prefix: '',
        locations: {
          '/': false,
          '/live/': { ws: true },
          '/plain/': {},
          '/disabled/': { ws: false },
          '/custom/': {
            ws: true,
            headers: {
              Connection: 'close',
              Upgrade: '$custom_upgrade',
            },
            directives: {
              proxy_http_version: '2',
              proxy_read_timeout: '30s',
            },
          },
        },
      },
    },
  });

  assert.equal(config.remotes.api.locations['/live/'].ws, true);
  assert.equal(config.remotes.api.locations['/plain/'].ws, false);
  assert.equal(config.remotes.api.locations['/disabled/'].ws, false);
  assert.equal(
    config.remotes.api.locations['/live/'].headers.Connection,
    '$connection_upgrade',
  );
  assert.equal(
    config.remotes.api.locations['/live/'].headers.Upgrade,
    '$http_upgrade',
  );
  assert.deepEqual(
    config.remotes.api.locations['/live/'].directives.proxy_http_version,
    ['1.1'],
  );
  assert.deepEqual(
    config.remotes.api.locations['/live/'].directives.proxy_read_timeout,
    ['1h'],
  );

  assert.equal(
    config.remotes.api.locations['/plain/'].headers.Connection,
    undefined,
  );
  assert.equal(
    config.remotes.api.locations['/plain/'].headers.Upgrade,
    undefined,
  );
  assert.equal(
    config.remotes.api.locations['/plain/'].directives.proxy_http_version,
    undefined,
  );
  assert.deepEqual(
    config.remotes.api.locations['/plain/'].directives.proxy_read_timeout,
    ['5s'],
  );
  assert.equal(
    config.remotes.api.locations['/disabled/'].headers.Connection,
    undefined,
  );
  assert.equal(
    config.remotes.api.locations['/disabled/'].headers.Upgrade,
    undefined,
  );
  assert.equal(
    config.remotes.api.locations['/disabled/'].directives.proxy_http_version,
    undefined,
  );
  assert.deepEqual(
    config.remotes.api.locations['/disabled/'].directives.proxy_read_timeout,
    ['5s'],
  );

  assert.equal(
    config.remotes.api.locations['/custom/'].headers.Connection,
    'close',
  );
  assert.equal(
    config.remotes.api.locations['/custom/'].headers.Upgrade,
    '$custom_upgrade',
  );
  assert.deepEqual(
    config.remotes.api.locations['/custom/'].directives.proxy_http_version,
    ['2'],
  );
  assert.deepEqual(
    config.remotes.api.locations['/custom/'].directives.proxy_read_timeout,
    ['30s'],
  );
});

test('resolveConfig supports external IdP upstreams', (t) => {
  const { config } = resolveForTest(t, {
    dex: {},
    client: {
      issuer: 'http://idp.localhost:5557/idp/',
    },
  });

  assert.equal(config.services.dex, undefined);
  assert.equal(config.services.nginx.depends_on, undefined);
  assert.deepEqual(config.services.nginx.extra_hosts, [
    'host.docker.internal:host-gateway',
  ]);
  assert.equal(config.services.oauth2_proxy.depends_on, undefined);
  assert.equal(config.services.oauth2_proxy.extra_hosts, undefined);
  assert.equal(config.services.oauth2_proxy.network_mode, 'service:nginx');
  assert.equal(config.remotes.idp.host, 'idp.localhost');
  assert.equal(config.remotes.idp.scheme, 'http');
  assert.equal(config.remotes.idp.port, 5557);
  assert.deepEqual(config.remotes.idp.locations, {});
  assert.equal(config.app.client.issuer, 'http://idp.localhost:5557/idp/');
  assert.equal(
    config.app.client.end_session_endpoint,
    'http://idp.localhost:5557/idp/logout',
  );
});

test('resolveConfig keeps an external issuer when a service is named dex', (t) => {
  const { config } = resolveForTest(t, {
    client: { issuer: 'https://idp.example.test' },
    services: { dex: { image: 'example/dex' } },
  });

  assert.equal(config.dex, undefined);
  assert.equal(config.remotes.idp.host, 'idp.example.test');
  assert.equal(config.app.client.token, undefined);
});

test('resolveConfig uses issuer scheme for external IdP upstream defaults', (t) => {
  const { config } = resolveForTest(t, {
    client: {
      issuer: 'https://idp.example.test/idp',
    },
  });

  assert.equal(config.remotes.idp.scheme, 'https');
  assert.equal(config.remotes.idp.port, 443);
  assert.deepEqual(config.remotes.idp.locations, {});
});

test('resolveConfig omits external IdP upstream locations for root issuer paths', (t) => {
  const { config } = resolveForTest(t, {
    client: {
      issuer: 'https://idp.example.test',
    },
  });

  assert.equal(config.remotes.idp.host, 'idp.example.test');
  assert.equal(config.remotes.idp.scheme, 'https');
  assert.equal(config.remotes.idp.port, 443);
  assert.deepEqual(config.remotes.idp.locations, {});
  assert.equal(config.app.client.issuer, 'https://idp.example.test');
  assert.equal(config.app.client.authorization, undefined);
  assert.equal(config.app.client.token, undefined);
  assert.equal(config.app.client.jwks, undefined);
});

test('resolveConfig preserves managed service defaults for partial service overrides', (t) => {
  const { config } = resolveForTest(t, {
    telemetry: {},
    client: {
      issuer: 'http://idp.localhost:5557/idp',
    },
    services: {
      nginx: {
        environment: {
          OTEL_EXPORTER_OTLP_ENDPOINT: 'http://collector:4317',
        },
        extra_hosts: ['idp.localhost:host-gateway'],
      },
    },
  });

  assert.deepEqual(config.services.nginx.extra_hosts, [
    'host.docker.internal:host-gateway',
    'idp.localhost:host-gateway',
  ]);
  assert.deepEqual(config.services.nginx.environment, {
    OTEL_EXPORTER_OTLP_ENDPOINT: 'http://collector:4317',
    OTEL_SERVICE_NAME: 'nginx',
    OTEL_SERVICE_NAMESPACE: 'test-app',
  });
  assert.equal(config.package, 'test-app');
  assert.equal(
    config.services.nginx.image,
    'ghcr.io/blakearoberts/visage-nginx:next',
  );
  assert.equal(config.files.nginx, './nginx');
  assert.deepEqual(config.services.oauth2_proxy.command, [
    '--config',
    '/etc/oauth2-proxy/config.toml',
  ]);
  assert.equal(config.services.oauth2_proxy.depends_on, undefined);
  assert.equal(config.services.oauth2_proxy.extra_hosts, undefined);
  assert.equal(config.services.oauth2_proxy.network_mode, 'service:nginx');
  assert.equal(config.services.otelcol.network_mode, undefined);
  assert.equal(config.services.otelcol.depends_on, undefined);
  assert.equal(config.telemetry, true);
});

test('resolveConfig normalizes remote location policies', (t) => {
  const { config } = resolveForTest(t, {
    remotes: {
      api: {
        host: 'api',
        port: 8080,
        prefix: '',
        locations: {
          '/': false,
          '/api/': {
            auth: { forward: 'access' },
            headers: {
              Host: 'api.internal',
              'X-Service': 'api',
            },
            directives: {
              proxy_buffer_size: '16k',
              proxy_hide_header: ['X-A', 'X-B'],
            },
          },
        },
      },
      metrics: {},
    },
  });

  assert.deepEqual(config.remotes.api.locations['/api/'].auth, {
    enabled: true,
    exchange: false,
    forward: 'access',
  });
  assert.equal(config.remotes.api.locations['/api/'].csrf, true);
  assert.deepEqual(config.remotes.api.locations['/api/'].headers, {
    Cookie: '""',
    'X-Auth-Request-User': '""',
    'X-Auth-Request-Email': '""',
    'X-Auth-Request-Groups': '""',
    'X-Auth-Request-Preferred-Username': '""',
    Authorization: '$visage_authorization',
    Host: 'api.internal',
    'X-Real-IP': '$remote_addr',
    'X-Forwarded-For': '$proxy_add_x_forwarded_for',
    'X-Forwarded-Host': '$request_authority',
    'X-Forwarded-Port': '$server_port',
    'X-Forwarded-Proto': '$scheme',
    'X-Service': 'api',
  });
  assert.deepEqual(config.remotes.api.locations['/api/'].directives, {
    proxy_buffer_size: ['16k'],
    proxy_connect_timeout: ['5s'],
    proxy_read_timeout: ['5s'],
    proxy_send_timeout: ['5s'],
    proxy_hide_header: ['X-A', 'X-B'],
  });
  assert.equal(config.remotes.metrics.host, 'metrics');
  assert.deepEqual(config.remotes.metrics.locations['/metrics/'].auth, {
    enabled: true,
    exchange: false,
    forward: false,
  });
  assert.equal(config.remotes.metrics.locations['/metrics/'].csrf, true);
  assert.deepEqual(config.remotes.metrics.locations['/metrics/'].directives, {
    proxy_connect_timeout: ['5s'],
    proxy_read_timeout: ['5s'],
    proxy_send_timeout: ['5s'],
  });
  assert.equal(
    config.remotes.metrics.locations['/metrics/'].headers?.Host,
    'metrics',
  );
  assert.equal(config.remotes.metrics.scheme, 'https');
  assert.equal(config.remotes.metrics.port, 443);
});

test('resolveConfig resolves scoped package names', (t) => {
  const root = tempCache(t);
  writeFileSync(
    join(root, 'package.json'),
    JSON.stringify({ name: '@blakearoberts/visage' }),
    'utf8',
  );

  const config = resolveConfig({
    ...resolveOptions({}),
    dir: root,
    appPort: 6173,
  });

  assert.equal(config.package, '@blakearoberts/visage');
});

test('resolveConfig resolves automatic token forwarding by upstream kind', (t) => {
  const { config } = resolveForTest(t, {
    services: {
      api: {
        image: 'example/api:test',
        upstream: {
          prefix: '',
          locations: { '/': false, '/api/': { auth: { forward: true } } },
        },
      },
    },
    remotes: {
      external: {
        prefix: '',
        locations: { '/': false, '/external/': { auth: { forward: true } } },
      },
    },
  });
  assert.ok(config.services.api.upstream);
  assert.equal(
    config.services.api.upstream.locations['/api/'].auth.forward,
    'id',
  );
  assert.equal(
    config.remotes.external.locations['/external/'].auth.forward,
    'access',
  );
  assert.equal(config.app.upstream.locations['/'].auth.forward, false);
});

test('resolveConfig resolves exchange and forwarding after location overrides', (t) => {
  const { config } = resolveForTest(t, {
    services: {
      api: {
        client: { id: 'reports' },
        upstream: {
          auth: { exchange: true },
          locations: {
            '/': true,
            '/access': { auth: { exchange: 'access', forward: true } },
            '/session': { auth: { exchange: false } },
            '/private': { auth: { forward: false } },
          },
        },
      },
    },
    remotes: { external: { auth: { exchange: 'id' } } },
  });

  const { api } = config.services;
  assert.ok(api.upstream);
  assert.equal(api.client?.id, 'reports');
  const { locations } = api.upstream;
  assert.deepEqual(locations['/api/'].auth, {
    enabled: true,
    exchange: 'id',
    forward: 'access',
  });
  assert.deepEqual(locations['/api/access'].auth, {
    enabled: true,
    exchange: 'access',
    forward: 'access',
  });
  assert.deepEqual(locations['/api/session'].auth, {
    enabled: true,
    exchange: false,
    forward: false,
  });
  assert.equal(locations['/api/private'].auth.forward, false);
  assert.equal(
    config.remotes.external.locations['/external/'].auth.forward,
    'access',
  );
});

test('resolveConfig applies CSRF defaults and overrides', (t) => {
  const { config } = resolveForTest(t, {
    remotes: {
      api: {
        prefix: '',
        locations: {
          '/': false,
          '/api/': {},
          '/browser/': { csrf: true },
          '/webhook/': { auth: { enabled: false } },
          '/custom/': { csrf: false },
        },
      },
    },
  });

  assert.equal(config.app.upstream.locations['/'].csrf, true);
  assert.equal(config.remotes.api.locations['/api/'].csrf, true);
  assert.equal(config.remotes.api.locations['/browser/'].csrf, true);
  assert.equal(config.remotes.api.locations['/webhook/'].csrf, false);
  assert.equal(config.remotes.api.locations['/custom/'].csrf, false);
  assert.ok(config.services.dex.upstream);
  assert.equal(config.services.dex.upstream.locations['/'].csrf, false);
});

test('resolveConfig lets services and remotes override their own defaults', (t) => {
  const { config } = resolveForTest(t, {
    services: {
      nginx: {
        image: 'custom-nginx:test',
        depends_on: ['api'],
        environment: {
          OTEL_SERVICE_NAME: 'custom-nginx',
          OTEL_SERVICE_NAMESPACE: 'custom-namespace',
        },
      },
      api: {
        image: 'example/api:test',
        command: ['serve'],
        upstream: {
          host: 'backend',
          prefix: '',
          locations: { '/': false, '/api/': {} },
        },
      },
    },
    remotes: {
      external: {
        host: 'external',
        port: 3000,
        prefix: '',
        locations: {
          '/': false,
          '/app/': {
            auth: { forward: 'access' },
            headers: { Upgrade: '$http_upgrade' },
          },
        },
      },
    },
  });

  assert.equal(config.services.nginx.image, 'custom-nginx:test');
  assert.deepEqual(config.services.nginx.depends_on, ['api']);
  assert.equal(
    config.services.nginx.environment?.OTEL_SERVICE_NAME,
    'custom-nginx',
  );
  assert.equal(
    config.services.nginx.environment?.OTEL_SERVICE_NAMESPACE,
    'custom-namespace',
  );
  const apiUpstream = config.services.api.upstream;
  assert.ok(apiUpstream);
  assert.equal(config.services.api.image, 'example/api:test');
  assert.deepEqual(config.services.api.command, ['serve']);
  assert.equal(apiUpstream.host, 'backend');
  assert.deepEqual(Object.keys(apiUpstream.locations), ['/api/']);
  assert.equal(
    apiUpstream.locations['/api/'].headers?.Host,
    'app.local.test:9443',
  );

  assert.equal(config.remotes.external.host, 'external');
  assert.equal(config.remotes.external.port, 3000);
  assert.deepEqual(config.remotes.external.locations['/app/'].auth, {
    enabled: true,
    exchange: false,
    forward: 'access',
  });
  assert.equal(
    config.remotes.external.locations['/app/'].headers?.Cookie,
    '""',
  );
  assert.equal(
    config.remotes.external.locations['/app/'].headers?.Host,
    'external:3000',
  );
  assert.equal(
    config.remotes.external.locations['/app/'].headers?.Upgrade,
    '$http_upgrade',
  );
});

test('resolveConfig keeps a remote named vite independent of the application', (t) => {
  const { config } = resolveForTest(t, {
    remotes: { vite: { host: 'other.example.test', auth: { forward: true } } },
  });
  assert.equal(config.app.upstream.host, 'host.docker.internal');
  assert.equal(config.app.upstream.port, 6173);
  assert.equal(config.remotes.vite.host, 'other.example.test');
  assert.equal(config.remotes.vite.scheme, 'https');
  assert.equal(config.remotes.vite.locations['/vite/'].auth.forward, 'access');
});

test('resolveConfig preserves Dex defaults with upstream overrides', (t) => {
  const { config } = resolveForTest(t, {
    services: { dex: { upstream: { ws: true } } },
  });
  const dex = config.services.dex.upstream;
  assert.ok(dex);
  assert.deepEqual(Object.keys(dex.locations), [
    '/',
    '= /token',
    '= /userinfo',
  ]);
  for (const path of ['= /token', '= /userinfo']) {
    assert.equal(
      dex.locations[path].headers.Authorization,
      '$http_authorization',
    );
  }
  const login = dex.locations['/'];
  assert.equal(dex.host, '127.0.0.1');
  assert.equal(dex.port, 5556);
  assert.equal(dex.scheme, 'http');
  assert.equal(login.ws, true);
  assert.deepEqual(login.auth, {
    enabled: false,
    exchange: false,
    forward: false,
  });
  assert.equal(login.csrf, false);
  assert.equal(login.headers.Cookie, 'dex_session=$cookie_dex_session');
  assert.deepEqual(login.directives.limit_req, [
    'zone=dex_password burst=5 nodelay',
  ]);
  assert.ok(dex.http);
  assert.match(dex.http, /~\^POST:\/auth\//);
});

test('resolveConfig uses the custom Dex host for authorization and logout and loopback for token and JWKS requests', (t) => {
  const { config } = resolveForTest(t, {
    services: { dex: { host: 'idp.local.test' } },
  });
  assert.deepEqual(config.hosts, ['app.local.test', 'idp.local.test']);
  assert.equal(config.app.client.issuer, 'https://idp.local.test:9443');
  assert.equal(
    config.app.client.authorization,
    'https://idp.local.test:9443/auth',
  );
  assert.equal(
    config.app.client.end_session_endpoint,
    'https://idp.local.test:9443/logout',
  );
  assert.equal(config.app.client.token, 'http://127.0.0.1:5556/token');
  assert.equal(config.app.client.jwks, 'http://127.0.0.1:5556/keys');
  assert.equal(
    config.app.client.redirectUris[0],
    'https://app.local.test:9443/session/callback',
  );
  assert.equal(config.app.cookie.cookie_name, '__Host-sess');
  assert.equal(config.app.cookie.cookie_domains, undefined);
  assert.ok(config.services.dex.upstream);
  assert.deepEqual(Object.keys(config.services.dex.upstream.locations), [
    '/',
    '= /token',
    '= /userinfo',
  ]);
  assert.equal(config.services.dex.upstream.locations['/'].auth.enabled, false);
  assert.ok(config.services.dex.upstream.http);
  assert.match(config.services.dex.upstream.http, /~\^POST:\/auth\//);
});

test('resolveConfig preserves backend addresses, paths, and independent authentication on service hosts', (t) => {
  const { config } = resolveForTest(t, {
    services: {
      api: { host: 'api.dev.test', upstream: { host: 'backend.internal' } },
      worker: { host: 'worker.dev.test', upstream: false },
      custom: {
        host: 'custom.dev.test',
        upstream: {
          prefix: '',
          locations: { '/custom/': { auth: { enabled: false } } },
        },
      },
    },
    remotes: {
      remote: {
        host: 'remote.internal',
        prefix: '',
        locations: { '/': false, '/remote/': {} },
      },
    },
  });
  assert.deepEqual(config.hosts, [
    'app.local.test',
    'api.dev.test',
    'worker.dev.test',
    'custom.dev.test',
    'idp.localhost',
  ]);
  assert.equal(config.services.worker.host, 'worker.dev.test');
  assert.equal(config.services.worker.upstream, undefined);
  assert.ok(config.services.api.upstream);
  assert.equal(config.services.api.upstream.locations['/'].auth.enabled, false);
  assert.equal(config.services.api.upstream.locations['/'].csrf, false);
  assert.equal(config.services.api.upstream.host, 'backend.internal');
  assert.equal(
    config.services.api.upstream.locations['/'].headers.Host,
    'api.dev.test:9443',
  );
  assert.ok(config.services.custom.upstream);
  assert.equal(
    config.services.custom.upstream.locations['/custom/'].auth.enabled,
    false,
  );
  assert.deepEqual(Object.keys(config.services.custom.upstream.locations), [
    '/custom/',
  ]);
  assert.equal(config.remotes.remote.host, 'remote.internal');
  assert.equal(config.remotes.remote.locations['/remote/'].auth.enabled, true);
});

test('resolveConfig preserves generated client secrets across repeated resolution', (t) => {
  const options = {
    ...resolveOptions({ services: { api: { client: {} } } }),
    dir: tempCache(t),
    appPort: 6173,
  };
  const first = resolveConfig(options);
  const second = resolveConfig(options);

  assert.partialDeepStrictEqual(first.app.client, options.client);
  assert.equal(first.services.api.client?.token, undefined);
  assert.equal(first.services.api.client?.jwks, undefined);
  assert.deepEqual(first.services.api.client, options.services.api.client);
  assert.deepEqual(second.secrets, first.secrets);
  assert.deepEqual(second.app.client, first.app.client);
  assert.deepEqual(second.services.api.client, first.services.api.client);
});

test('resolved options preserve the full configuration across a JSON round trip', (t) => {
  const options = resolveOptions({
    dir: tempCache(t),
    telemetry: true,
    services: { api: { client: {}, upstream: { port: 8080 } } },
    remotes: { docs: { host: 'docs.example.com' } },
  });
  const restored = JSON.parse(JSON.stringify(options));
  assert.deepEqual(restored, options);
  assert.deepEqual(
    resolveConfig({ ...restored, appPort: 6173 }),
    resolveConfig({ ...options, appPort: 6173 }),
  );
});

test('resolveOptions normalizes telemetry booleans and options', () => {
  for (const [telemetry, expected] of [
    [undefined, false],
    [false, false],
    [true, { fluentd: '127.0.0.1:24224' }],
    [{}, { fluentd: '127.0.0.1:24224' }],
  ] as const) {
    assert.deepEqual(resolveOptions({ telemetry }).telemetry, expected);
  }
});

test('resolveConfig applies Dex defaults', (t) => {
  const { config } = resolveForTest(t);

  assert.ok(config.dex);
  const { expiry, sessions, users } = config.dex;
  assert.deepEqual(
    { expiry, sessions, users },
    {
      expiry: {
        idTokens: '1m',
        refreshTokens: {
          reuseInterval: '1s',
          validIfNotUsedFor: '720h',
          absoluteLifetime: '720h',
        },
      },
      sessions: {
        absoluteLifetime: '720h',
        validIfNotUsedFor: '720h',
        ssoSharedWithDefault: 'all',
      },
      users: [
        {
          email: 'user@example.com',
          password: 'visage-password',
          username: 'user',
          userID: 'user@example.com',
        },
      ],
    },
  );
});

test('resolveConfig preserves Dex defaults with partial overrides', (t) => {
  const { config } = resolveForTest(t, {
    dex: {
      expiry: { refreshTokens: { reuseInterval: '2s' } },
      sessions: { absoluteLifetime: '1440h' },
    },
  });

  assert.ok(config.dex);
  assert.deepEqual(config.dex.expiry, {
    idTokens: '1m',
    refreshTokens: {
      reuseInterval: '2s',
      validIfNotUsedFor: '720h',
      absoluteLifetime: '720h',
    },
  });
  assert.deepEqual(config.dex.sessions, {
    absoluteLifetime: '1440h',
    validIfNotUsedFor: '720h',
    ssoSharedWithDefault: 'all',
  });
});

test('resolveConfig applies Dex overrides', (t) => {
  const { config } = resolveForTest(t, {
    dex: {
      sessions: { absoluteLifetime: '8760h', validIfNotUsedFor: '8760h' },
      expiry: {
        idTokens: '10m',
        authRequests: '2m',
        refreshTokens: {
          validIfNotUsedFor: '1h',
          absoluteLifetime: '8h',
          reuseInterval: '10s',
        },
      },
      users: [
        {
          email: 'admin@example.com',
          password: 'secret',
        },
        {
          email: 'reader@example.com',
          password: 'reader-password',
          username: 'reader',
          userID: 'reader-1',
        },
      ],
    },
  });

  assert.ok(config.dex);
  const { expiry, sessions, users } = config.dex;
  assert.deepEqual(
    { expiry, sessions, users },
    {
      sessions: {
        absoluteLifetime: '8760h',
        validIfNotUsedFor: '8760h',
        ssoSharedWithDefault: 'all',
      },
      expiry: {
        idTokens: '10m',
        authRequests: '2m',
        refreshTokens: {
          validIfNotUsedFor: '1h',
          absoluteLifetime: '8h',
          reuseInterval: '10s',
        },
      },
      users: [
        {
          email: 'admin@example.com',
          password: 'secret',
          username: 'admin',
          userID: 'admin@example.com',
        },
        {
          email: 'reader@example.com',
          password: 'reader-password',
          username: 'reader',
          userID: 'reader-1',
        },
      ],
    },
  );
});

test('resolveOptions applies public defaults', () => {
  const options = resolveOptions({});

  assert.equal(options.dir, process.cwd());
  assert.equal(options.host, 'localhost');
  assert.equal(options.port, 9001);
  assert.equal(options.telemetry, false);
  assert.equal(options.services.otelcol, undefined);
  assert.equal(options.remotes.otelcol, undefined);
  assert.deepEqual(options.cookie, {
    cookie_name: '__Host-sess',
    cookie_expire: '720h',
    cookie_refresh: '30s',
    cookie_path: '/',
  });
  assert.deepEqual(options.dex, {
    expiry: {
      idTokens: '1m',
      refreshTokens: {
        reuseInterval: '1s',
        validIfNotUsedFor: '720h',
        absoluteLifetime: '720h',
      },
    },
    sessions: {
      absoluteLifetime: '720h',
      validIfNotUsedFor: '720h',
      ssoSharedWithDefault: 'all',
    },
    users: [{ email: 'user@example.com', password: 'visage-password' }],
  });
  assert.equal(options.client.issuer, 'https://idp.localhost:9001');
  assert.match(
    options.secrets.VISAGE_IDP_LOCALHOST_APP_CLIENT_SECRET,
    /^[A-Za-z0-9_-]{43}$/,
  );
  assert.deepEqual(options.scopes, ['openid', 'offline_access']);
  assert.partialDeepStrictEqual(options.client, {
    id: 'https://localhost:9001',
    public: false,
    redirectUris: ['https://localhost:9001/session/callback'],
    postLogoutRedirectUris: ['https://localhost:9001'],
  });
});

test('resolveOptions prefixes cookie names only without configured domains', () => {
  for (const [cookie, name] of [
    [{ name: 'custom' }, '__Host-custom'],
    [{ name: 'custom', path: '/' }, '__Host-custom'],
    [{ name: 'custom', domains: [] }, '__Host-custom'],
    [{ name: 'custom', domains: ['.local.test'] }, 'custom'],
    [{ name: '__Host-custom' }, '__Host-custom'],
  ] as const) {
    const options = resolveOptions({ cookie });
    assert.equal(options.cookie.cookie_name, name);
    assert.equal(options.cookie.cookie_path, '/');
  }
});

test('resolveOptions avoids automatic host prefixes for scoped cookie paths', () => {
  for (const domains of [undefined, []]) {
    const options = resolveOptions({
      cookie: { name: 'custom', path: '/app/', domains },
    });
    assert.equal(options.cookie.cookie_name, 'custom');
    assert.equal(options.cookie.cookie_path, '/app/');
  }
});

test('resolveOptions applies cookie overrides', () => {
  const options = resolveOptions({
    cookie: {
      name: 'custom',
      expire: '30m',
      refresh: '5m',
      domains: ['.local.test', 'app.local.test'],
      path: '/app/',
    },
  });

  assert.deepEqual(options.cookie, {
    cookie_name: 'custom',
    cookie_expire: '30m',
    cookie_refresh: '5m',
    cookie_domains: ['.local.test', 'app.local.test'],
    cookie_path: '/app/',
  });
});

test('resolveOptions applies OAuth2 client overrides', () => {
  const options = resolveOptions({
    scopes: ['openid', 'email'],
    client: {
      id: 'local-app',
      secret: 'local-secret',
      postLogoutRedirectUri: 'https://localhost:9001/signed-out',
    },
  });

  assert.deepEqual(options.scopes, ['openid', 'email']);
  assert.partialDeepStrictEqual(options.client, {
    id: 'local-app',
    secret: 'local-secret',
    public: false,
    redirectUris: ['https://localhost:9001/session/callback'],
    postLogoutRedirectUris: ['https://localhost:9001/signed-out'],
  });
});

test('resolveOptions supports OAuth2 public PKCE clients', () => {
  const options = resolveOptions({
    scopes: ['openid', 'email', 'profile', 'offline_access'],
    client: { id: 'local-app', public: true },
  });

  assert.deepEqual(options.scopes, [
    'openid',
    'email',
    'profile',
    'offline_access',
  ]);
  assert.partialDeepStrictEqual(options.client, {
    id: 'local-app',
    public: true,
    redirectUris: ['https://localhost:9001/session/callback'],
    postLogoutRedirectUris: ['https://localhost:9001'],
  });
});

test('resolveOptions canonicalizes generated public origins', () => {
  const { client, services } = resolveOptions({
    host: 'App.Example',
    port: 443,
    services: {
      api: { host: 'API.Example', client: {} },
      dex: { host: 'IdP.Example' },
    },
  });
  assert.equal(client.id, 'https://app.example');
  assert.equal(client.issuer, 'https://idp.example');
  assert.deepEqual(client.redirectUris, [
    'https://app.example/session/callback',
  ]);
  assert.equal(services.api.client?.id, 'https://api.example');
  assert.deepEqual(services.api.client.postLogoutRedirectUris, [
    'https://api.example',
  ]);
});

test('resolveOptions preserves explicit URL client IDs verbatim', () => {
  const id = 'https://App.Example:443';
  const api = 'https://API.Example:443/reports';
  const { client, services } = resolveOptions({
    client: { id },
    services: { api: { client: { id: api } } },
  });
  assert.equal(client.id, id);
  assert.equal(services.api.client?.id, api);
});

test('resolveOptions resolves service client defaults and overrides', () => {
  const options = resolveOptions({
    host: 'app.local.test',
    port: 9443,
    dex: {},
    services: {
      grafana: {
        host: 'g.localhost',
        client: {
          id: 'metrics',
          secret: 'metrics-secret',
          redirectUri: 'https://g.localhost:9443/login/generic_oauth',
        },
      },
      native: { client: {} },
      public_app: { host: 'public.local.test', client: { public: true } },
    },
  });
  assert.equal(options.client.id, 'https://app.local.test:9443');
  assert.deepEqual(options.services.grafana.client, {
    issuer: 'https://idp.localhost:9443',
    id: 'metrics',
    secret: 'metrics-secret',
    name: 'metrics',
    public: false,
    redirectUris: ['https://g.localhost:9443/login/generic_oauth'],
    postLogoutRedirectUris: ['https://g.localhost:9443'],
  });
  assert.ok(options.services.native.client);
  assert.ok(options.services.public_app.client);
  assert.equal(
    options.secrets.VISAGE_IDP_LOCALHOST_PUBLIC_APP_CLIENT_SECRET,
    undefined,
  );
  assert.equal(options.services.native.client, options.client);
  assert.deepEqual(options.services.native.secrets, [
    'VISAGE_IDP_LOCALHOST_APP_CLIENT_SECRET',
  ]);
  assert.deepEqual(options.services.public_app.client, {
    name: 'public_app',
    issuer: 'https://idp.localhost:9443',
    id: 'https://public.local.test:9443',
    public: true,
    redirectUris: ['https://public.local.test:9443/session/callback'],
    postLogoutRedirectUris: ['https://public.local.test:9443'],
  });
});

test('resolveOptions rejects a public service client that inherits a confidential app client ID', () => {
  assert.throws(
    () =>
      resolveOptions({
        client: { id: 'web' },
        services: { api: { client: { public: true } } },
      }),
    /Shared OAuth clients must agree on public status/,
  );
});

test('resolveOptions rejects conflicting service client defaults in either order', () => {
  const a = { client: { id: 'shared' } };
  const b = { client: { id: 'shared', public: true } };
  for (const services of [
    { a, b },
    { b, a },
  ]) {
    assert.throws(
      () => resolveOptions({ services }),
      /Shared OAuth clients must agree on public status/,
    );
  }
});

test('resolveOptions prefers the public service origin for exchange', () => {
  const { services } = resolveOptions({
    services: {
      reports: {
        host: 'reports.localhost',
        upstream: { port: 8080, auth: { enabled: true, exchange: true } },
      },
    },
  });
  assert.equal(services.reports.client?.id, 'https://reports.localhost:9001');
});

test('resolveOptions shares public exchange clients by upstream origin', () => {
  const { client, services, remotes } = resolveOptions({
    services: {
      metrics: {
        upstream: {
          scheme: 'https',
          host: 'api.example.org',
          locations: { '/metrics': { auth: { exchange: true } } },
        },
      },
    },
    remotes: {
      api: { host: 'api.example.org', auth: { exchange: true } },
      reports: {
        host: 'api.example.org',
        port: 443,
        locations: { '/reports': { auth: { exchange: 'access' } } },
      },
      local: { scheme: 'http', port: 8080, auth: { exchange: true } },
    },
  });
  assert.equal(remotes.api.client?.id, 'https://api.example.org');
  assert.equal(remotes.api.client.issuer, client.issuer);
  assert.equal(remotes.api.client.public, true);
  assert.equal(services.metrics.client, remotes.api.client);
  assert.equal(services.metrics.secrets, undefined);
  assert.equal(remotes.reports.client, remotes.api.client);
  assert.equal(remotes.local.client?.id, 'http://local:8080');
});

test('resolveOptions skips upstream clients when no location exchanges tokens', () => {
  const { services, remotes } = resolveOptions({
    services: {
      reports: { upstream: { auth: { exchange: true, forward: false } } },
    },
    remotes: {
      api: {
        auth: { exchange: true },
        locations: {
          '/public': { auth: { enabled: false } },
          '/session': { auth: { exchange: false } },
          '/private': { auth: { forward: false } },
        },
      },
    },
  });
  assert.equal(remotes.api.client, undefined);
  assert.equal(services.reports.client, undefined);
});

test('resolveOptions uses workload names for URL client IDs', () => {
  const origin = 'https://localhost:9001';
  const { client, services } = resolveOptions({
    client: { id: origin },
    services: { reports: { client: { id: origin + '/reports' } } },
  });
  assert.equal(client.name, 'app');
  assert.equal(services.reports.client?.id, origin + '/reports');
  assert.deepEqual(services.reports.secrets, [
    'VISAGE_IDP_LOCALHOST_REPORTS_CLIENT_SECRET',
  ]);
});

test('resolveOptions rejects distinct clients with the same secret name', () => {
  for (const client of [
    { id: 'Web' },
    { id: 'web', issuer: 'https://login.example/two' },
  ]) {
    assert.throws(
      () =>
        resolveOptions({
          client: { id: 'web', issuer: 'https://login.example/one' },
          services: { reports: { client } },
        }),
      /OAuth client secret names must be unique/,
    );
  }
});

test('resolveOptions shares clients by issuer and ID', () => {
  const { client, services } = resolveOptions({
    services: {
      s1: { client: {} },
      s2: { client: { id: 'https://localhost:9001' } },
      s3: {
        client: {
          id: 'https://localhost:9001',
          issuer: 'https://idp.localhost:9001',
        },
      },
    },
  });
  assert.deepEqual(services.s1.client, client);
  assert.deepEqual(services.s2.client, client);
  assert.deepEqual(services.s3.client, client);
});

test('resolveOptions uses the same Dex client defaults for implicit and explicit hosts', () => {
  const { services } = resolveOptions({
    services: { dex: { client: {} } },
  });
  const explicit = resolveOptions({
    services: { dex: { host: 'idp.localhost', client: {} } },
  });
  assert.deepEqual(services.dex.client, explicit.services.dex.client);
  assert.equal(services.dex.client?.id, 'https://idp.localhost:9001');
  assert.deepEqual(services.dex.client?.redirectUris, [
    'https://idp.localhost:9001/session/callback',
  ]);
});

test('resolveOptions merges base service defaults', () => {
  const input = {
    telemetry: true,
    services: {
      dex: { environment: { EXAMPLE: 'value' } },
      nginx: { image: 'custom/nginx' },
    },
  };
  const before = structuredClone(input);
  const { services } = resolveOptions(input);
  assert.deepEqual(input, before);
  assert.deepEqual(services.dex.environment, {
    DEX_SESSIONS_ENABLED: 'true',
    EXAMPLE: 'value',
  });
  assert.equal(services.nginx.image, 'custom/nginx');
  assert.deepEqual(services.nginx.secrets, [
    'VISAGE_IDP_LOCALHOST_APP_CLIENT_SECRET',
    'VISAGE_EDGE_KEY',
  ]);
  assert.deepEqual(services.oauth2_proxy.secrets, [
    'VISAGE_IDP_LOCALHOST_APP_CLIENT_SECRET',
    'OAUTH2_PROXY_COOKIE_SECRET',
  ]);
  assert.deepEqual(services.nginx.depends_on, ['otelcol']);
  assert.deepEqual(services.oauth2_proxy.depends_on, ['dex']);
  assert.deepEqual(services.otelcol.ports, ['127.0.0.1:24224:24224']);
  assert.equal(services.vite_loopback.network_mode, 'host');
  assert.equal(services.vite_loopback.command, undefined);
});

test('resolveOptions resolves default routes for an empty service upstream', () => {
  for (const host of [undefined, 'api.dev.test']) {
    const { services } = resolveOptions({
      services: { api: { host, upstream: {} } },
    });
    assert.ok(services.api.upstream);
    assert.deepEqual(
      Object.keys(services.api.upstream.locations),
      host === undefined ? ['/api/', '= /api'] : ['/'],
    );
    assert.equal(services.api.upstream.host, 'api');
  }
});

test('resolveOptions applies the upstream prefix after the exact location modifier', () => {
  const { remotes } = resolveOptions({
    remotes: { session: { locations: { '= /userinfo': true } } },
  });
  assert.deepEqual(Object.keys(remotes.session.locations), [
    '= /session/userinfo',
  ]);
});

test('resolveConfig applies upstream prefixes to listed locations and defaults to a root mount', (t) => {
  const { config } = resolveForTest(t, {
    services: { backend: { upstream: { prefix: '/backend/' } } },
    remotes: {
      api: { locations: { '/v1/': true } },
      root: { prefix: '/custom/', locations: { '/': true, '/health': true } },
      mount: { prefix: '/mount' },
      empty: { prefix: '/empty', locations: {} },
    },
  });
  assert.deepEqual(Object.keys(config.remotes.api.locations), ['/api/v1/']);
  assert.deepEqual(Object.keys(config.remotes.root.locations), [
    '/custom/',
    '= /custom',
    '/custom/health',
  ]);
  assert.deepEqual(Object.keys(config.remotes.mount.locations), [
    '/mount/',
    '= /mount',
  ]);
  assert.ok(config.services.backend.upstream);
  assert.deepEqual(Object.keys(config.services.backend.upstream.locations), [
    '/backend/',
    '= /backend',
  ]);
  assert.deepEqual(Object.keys(config.remotes.empty.locations), []);
  assert.equal(
    config.remotes.api.locations['/api/v1/'].directives.rewrite,
    undefined,
  );
});

test('resolveConfig disables all locations without disabling the upstream', (t) => {
  const { config } = resolveForTest(t, {
    services: {
      api: { upstream: { locations: false } },
      hosted: { host: 'hosted.dev.test', upstream: { locations: false } },
    },
    remotes: { remote: { locations: false } },
  });
  assert.ok(config.services.api.upstream);
  assert.ok(config.services.hosted.upstream);
  for (const upstream of [
    config.services.api.upstream,
    config.services.hosted.upstream,
    config.remotes.remote,
  ]) {
    assert.deepEqual(upstream.locations, {});
    assert.equal(upstream.port, upstream.scheme === 'https' ? 443 : 80);
  }
});

test('resolveOptions defaults to authentication and CSRF when a service explicitly uses the app host', () => {
  const host = 'app.local.test';
  const { services } = resolveOptions({
    host,
    services: { api: { host } },
  });

  assert.partialDeepStrictEqual(services.api.upstream?.locations['/api/'], {
    auth: { enabled: true },
    csrf: true,
  });
});

test('resolveConfig preserves explicit authentication overrides on public-host services', (t) => {
  const { config } = resolveForTest(t, {
    services: {
      hosted: {
        host: 'hosted.dev.test',
        upstream: {
          auth: { forward: true },
          locations: { '/': true, '/protected/': { auth: { enabled: true } } },
        },
      },
      protected: {
        host: 'protected.dev.test',
        upstream: {
          auth: { enabled: true },
          locations: { '/': true, '/public/': { auth: { enabled: false } } },
        },
      },
    },
  });
  assert.ok(config.services.hosted.upstream);
  const hosted = config.services.hosted.upstream.locations;
  assert.deepEqual(hosted['/'].auth, {
    enabled: false,
    exchange: false,
    forward: 'id',
  });
  assert.equal(hosted['/'].csrf, false);
  assert.equal(hosted['/protected/'].auth.enabled, true);
  assert.equal(hosted['/protected/'].csrf, true);
  assert.ok(config.services.protected.upstream);
  const protectedLocations = config.services.protected.upstream.locations;
  assert.equal(protectedLocations['/'].auth.enabled, true);
  assert.equal(protectedLocations['/'].csrf, true);
  assert.equal(protectedLocations['/public/'].auth.enabled, false);
  assert.equal(protectedLocations['/public/'].csrf, false);
});

test('resolveConfig mounts the Visage CA by default and preserves mount overrides', (t) => {
  const { config } = resolveForTest(t, {
    services: {
      hosted: { host: 'hosted.dev.test' },
      disabled: { upstream: false },
      custom: {
        host: 'custom.dev.test',
        mounts: {
          '/etc/ssl/certs/visage.pem': {
            bind: '/custom/ca.pem',
            read_only: false,
          },
          '/data': { volume: 'custom-data' },
        },
      },
      ordinary: {},
    },
  });
  for (const name of ['hosted', 'disabled', 'ordinary']) {
    assert.deepEqual(config.services[name].volumes, [
      {
        type: 'bind',
        target: '/etc/ssl/certs/visage.pem',
        source: join(config.cache, 'nginx/certs/ca.crt'),
        read_only: true,
      },
    ]);
  }
  assert.deepEqual(config.services.custom.volumes, [
    {
      type: 'bind',
      target: '/etc/ssl/certs/visage.pem',
      source: '/custom/ca.pem',
      read_only: false,
    },
    {
      type: 'volume',
      target: '/data',
      source: 'custom-data',
      read_only: undefined,
    },
  ]);
});

test('resolveConfig resolves relative service paths from dir and preserves absolute paths', (t) => {
  const { config } = resolveForTest(t, {
    dir: './project',
    services: {
      relative: {
        build: './image',
        mounts: { '/config': { bind: './config.ini' } },
      },
      absolute: {
        build: '/srv/image',
        mounts: { '/config': { bind: '/srv/config.ini' } },
      },
    },
  });

  assert.equal(config.cache, resolve('project/.visage'));
  assert.equal(config.services.relative.build, resolve('project/image'));
  assert.equal(
    config.services.relative.volumes.find(({ target }) => target === '/config')
      ?.source,
    resolve('project/config.ini'),
  );
  assert.equal(config.services.absolute.build, '/srv/image');
  assert.equal(
    config.services.absolute.volumes.find(({ target }) => target === '/config')
      ?.source,
    '/srv/config.ini',
  );
});
