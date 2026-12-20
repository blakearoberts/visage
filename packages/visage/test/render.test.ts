import assert from 'node:assert/strict';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';

import { parse } from 'yaml';

import {
  DockerImages,
  resolveConfig,
  resolveOptions,
  VisageEdgeKeyHeader,
  type VisageConfig,
} from '../src/config.ts';
import { writeComposeConfig } from '../src/render/compose.ts';
import { validateDexPassword, writeDexConfig } from '../src/render/dex.ts';
import { writeNginxAssets } from '../src/render/nginx.ts';
import { writeOauth2ProxyConfig } from '../src/render/oauth2-proxy.ts';
import type { VisageOptions } from '../src/types.ts';

function resolvedConfig(
  t: TestContext,
  options: VisageOptions = {},
): VisageConfig {
  const dir = mkdtempSync(join(tmpdir(), 'visage-render-test-'));
  mkdirSync(join(dir, '.visage'));
  writeFileSync(
    join(dir, 'package.json'),
    JSON.stringify({ name: 'render-test' }),
  );
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  return resolveConfig({
    ...resolveOptions({
      dir,
      host: 'app.local.test',
      port: 9443,
      ...options,
    }),
    appPort: 6173,
  });
}

function readGenerated(config: VisageConfig, file: string) {
  return readFileSync(join(config.cache, file), 'utf8');
}

function readGeneratedNginx(config: VisageConfig, file: string) {
  return readGenerated(config, join(config.files.nginx, file));
}

function locationBlock(rendered: string, path: string) {
  const marker = `location ${path} {`;
  const start = rendered.indexOf(marker);
  assert.notEqual(start, -1, `expected nginx location for ${path}`);

  const remaining = rendered.slice(start);
  const end = remaining.indexOf('\n        }');
  assert.notEqual(end, -1, `expected nginx location close for ${path}`);
  return remaining.slice(0, end);
}

function upstreamBlock(rendered: string, name: string) {
  const marker = `upstream ${name} {`;
  const start = rendered.indexOf(marker);
  assert.notEqual(start, -1, `expected nginx upstream for ${name}`);

  const remaining = rendered.slice(start);
  const end = remaining.indexOf('\n    }');
  assert.notEqual(end, -1, `expected nginx upstream close for ${name}`);
  return remaining.slice(0, end);
}

function locationCount(rendered: string, path: string) {
  const pattern = new RegExp(`^\\s*location ${path} \\{`, 'gm');
  return rendered.match(pattern)?.length ?? 0;
}

function parseKeyValueConfig(contents: string) {
  return Object.fromEntries(
    contents
      .trim()
      .split('\n')
      .map((line: string) => {
        const separator = line.indexOf(' = ');
        assert.notEqual(separator, -1, `expected key/value line: ${line}`);

        const key = line.slice(0, separator);
        const value = line.slice(separator + 3);
        if (value.startsWith('"') || value.startsWith('[')) {
          return [key, JSON.parse(value)];
        }
        if (value === 'true') return [key, true];
        if (value === 'false') return [key, false];
        return [key, value];
      }),
  );
}

test('validateDexPassword enforces password length without truncation', () => {
  for (const password of [
    'a'.repeat(15),
    'a'.repeat(64),
    'é'.repeat(36),
    '😀'.repeat(18),
  ]) {
    assert.doesNotThrow(() => validateDexPassword(password));
  }

  for (const password of ['', 'a'.repeat(14), 'a'.repeat(65), '😀'.repeat(8)]) {
    assert.throws(() => validateDexPassword(password), {
      message: 'Password must be between 15 and 64 characters',
    });
  }

  for (const password of ['é'.repeat(37), '😀'.repeat(19)]) {
    assert.throws(() => validateDexPassword(password), {
      message: 'Password must not exceed 72 UTF-8 bytes',
    });
  }
});

test('writeComposeConfig declares shared named volumes from service mounts', (t) => {
  const config = resolvedConfig(t, {
    services: {
      storage: {
        image: 'example/storage:test',
        mounts: {
          '/data': { volume: 'data' },
        },
      },
      backup: {
        image: 'example/backup:test',
        mounts: {
          '/snapshot': { volume: 'data', read_only: true },
          '/backups': { volume: 'backups.daily' },
        },
      },
    },
  });

  writeComposeConfig(config);

  const compose = parse(readGenerated(config, config.files.compose));
  assert.deepEqual(compose.volumes, { data: {}, 'backups.daily': {} });
  assert.partialDeepStrictEqual(compose.services.storage.volumes, [
    { type: 'volume', source: 'data', target: '/data' },
  ]);
  assert.partialDeepStrictEqual(compose.services.backup.volumes, [
    { type: 'volume', source: 'data', target: '/snapshot', read_only: true },
    { type: 'volume', source: 'backups.daily', target: '/backups' },
  ]);
});

test('writeComposeConfig preserves bind and tmpfs mounts without named declarations', (t) => {
  const config = resolvedConfig(t, {
    services: {
      storage: {
        image: 'example/storage:test',
        mounts: {
          '/etc/config.json': { bind: 'config', read_only: true },
          '/assets': { bind: '/srv/assets' },
          '/scratch': {},
          '/cache': { mode: 0o1777 },
        },
      },
    },
  });

  writeComposeConfig(config);

  const compose = parse(readGenerated(config, config.files.compose));
  assert.deepEqual(compose.volumes, {});
  assert.partialDeepStrictEqual(compose.services.storage.volumes, [
    {
      type: 'bind',
      source: join(config.cache, '../config'),
      target: '/etc/config.json',
      read_only: true,
    },
    { type: 'bind', source: '/srv/assets', target: '/assets' },
    { type: 'tmpfs', target: '/scratch', tmpfs: {} },
    { type: 'tmpfs', target: '/cache', tmpfs: { mode: 0o1777 } },
  ]);
});

test('writeComposeConfig renders base services and custom services', (t) => {
  const config = resolvedConfig(t, {
    services: {
      dex: { host: 'login.localhost' },
      external: {
        client: {
          id: 'external',
          public: true,
          issuer: 'https://other.example',
        },
      },
      nginx: {
        networks: ['edge'],
        environment: {
          CUSTOM_NGINX_SETTING: 'value',
        },
        mounts: {
          '/etc/nginx/conf.d/extra.conf': {
            bind: './nginx-extra.conf',
            read_only: true,
          },
        },
      },
      oauth2_proxy: {
        mounts: {
          '/etc/oauth2-proxy/extra.yml': {
            bind: './oauth2-proxy-extra.yml',
            read_only: true,
          },
        },
      },
      api: {
        image: 'example/api:test',
        command: ['serve'],
        security_opt: [],
        cap_drop: ['NET_RAW'],
        read_only: false,
        networks: ['backend'],
        environment: { API_MODE: 'test' },
        depends_on: ['nginx'],
        mounts: {
          '/etc/api/api.yml': { bind: './api.yml', read_only: true },
        },
        upstream: {
          prefix: '',
          locations: { '/': false, '/api/': {} },
        },
      },
      db: {
        image: 'example/db:test',
        client: { id: 'db', public: true },
        networks: ['backend'],
        upstream: false,
      },
    },
  });

  writeComposeConfig(config);

  const compose = parse(readGenerated(config, config.files.compose), {
    merge: true,
  });
  for (const name of Object.keys(compose.services)) {
    assert.equal(compose.services[name].logging, undefined);
  }
  assert.deepEqual(compose.services.dex.command, [
    'dex',
    'serve',
    '/etc/dex/dex.yaml',
  ]);
  assert.equal(compose.services.dex.restart, 'always');
  assert.equal(compose.services.dex.network_mode, 'service:nginx');
  assert.equal(compose.services.dex.environment.DEX_SESSIONS_ENABLED, 'true');
  assert.deepEqual(compose.services.dex.volumes, [
    {
      type: 'bind',
      source: join(config.cache, 'nginx/certs/ca.crt'),
      target: '/etc/ssl/certs/visage.pem',
      read_only: true,
    },
    {
      type: 'bind',
      source: join(config.cache, 'dex.yaml'),
      target: '/etc/dex/dex.yaml',
      read_only: true,
    },
  ]);
  assert.deepEqual(compose.services.dex.secrets, [
    'VISAGE_LOGIN_LOCALHOST_APP_CLIENT_SECRET',
  ]);
  assert.equal(compose.services.nginx.restart, 'always');
  assert.deepEqual(compose.services.nginx.environment, {
    OTEL_EXPORTER_OTLP_ENDPOINT: 'http://otelcol:4317',
    OTEL_SERVICE_NAME: 'nginx',
    OTEL_SERVICE_NAMESPACE: 'render-test',
    CUSTOM_NGINX_SETTING: 'value',
  });
  assert.deepEqual(compose.services.nginx.secrets, [
    'VISAGE_LOGIN_LOCALHOST_APP_CLIENT_SECRET',
    'VISAGE_EDGE_KEY',
  ]);
  assert.deepEqual(compose.services.nginx.ports, ['127.0.0.1:9443:9443']);
  assert.deepEqual(compose.services.nginx.extra_hosts, [
    'host.docker.internal:host-gateway',
  ]);
  assert.equal(compose.services.nginx.depends_on, undefined);
  assert.partialDeepStrictEqual(compose.services.nginx.volumes, [
    {
      type: 'bind',
      source: join(config.cache, 'nginx/certs'),
      target: '/etc/nginx/certs',
      read_only: true,
    },
    {
      type: 'bind',
      source: join(config.cache, 'nginx/nginx.conf'),
      target: '/etc/nginx/nginx.conf',
      read_only: true,
    },
    {
      type: 'tmpfs',
      target: '/etc/nginx/http.d',
      tmpfs: { mode: 0o1777 },
    },
    { type: 'tmpfs', target: '/var/cache/nginx', tmpfs: { mode: 0o1777 } },
    {
      type: 'bind',
      source: join(config.cache, '../nginx-extra.conf'),
      target: '/etc/nginx/conf.d/extra.conf',
      read_only: true,
    },
  ]);
  assert.equal(compose.services.oauth2_proxy.extra_hosts, undefined);
  assert.deepEqual(compose.services.oauth2_proxy.depends_on, ['dex']);
  assert.equal(compose.services.oauth2_proxy.network_mode, 'service:nginx');
  assert.equal(compose.services.oauth2_proxy.networks, undefined);
  assert.equal(compose.services.oauth2_proxy.restart, 'always');
  assert.partialDeepStrictEqual(compose.services.oauth2_proxy.volumes, [
    {
      type: 'bind',
      source: join(config.cache, 'oauth2-proxy.toml'),
      target: '/etc/oauth2-proxy/config.toml',
      read_only: true,
    },
    {
      type: 'bind',
      source: join(config.cache, '../oauth2-proxy-extra.yml'),
      target: '/etc/oauth2-proxy/extra.yml',
      read_only: true,
    },
  ]);
  assert.deepEqual(compose.services.oauth2_proxy.secrets, [
    'VISAGE_LOGIN_LOCALHOST_APP_CLIENT_SECRET',
    'OAUTH2_PROXY_COOKIE_SECRET',
  ]);
  assert.equal(compose.services.vite_loopback.image, DockerImages.socat.image);
  assert.equal(
    compose.services.vite_loopback.command,
    'tcp-listen:6173,fork,bind=host.docker.internal tcp-connect:127.0.0.1:6173',
  );
  assert.deepEqual(compose.services.vite_loopback.extra_hosts, [
    'host.docker.internal:host-gateway',
  ]);
  assert.equal(compose.services.vite_loopback.network_mode, 'host');
  assert.deepEqual(compose.services.vite_loopback.profiles, ['linux']);
  assert.equal(compose.services.vite_loopback.restart, 'always');
  assert.partialDeepStrictEqual(compose.services.api, {
    image: 'example/api:test',
    command: ['serve'],
    environment: { API_MODE: 'test' },
    depends_on: ['nginx'],
    restart: 'on-failure',
    stop_grace_period: '10s',
    volumes: [
      {
        type: 'bind',
        source: join(config.cache, '../api.yml'),
        target: '/etc/api/api.yml',
        read_only: true,
      },
    ],
    networks: ['api', 'backend'],
    security_opt: [],
    cap_drop: ['NET_RAW'],
    read_only: false,
  });
  for (const name of Object.keys(compose.services)) {
    assert.equal(compose.services[name].upstream, undefined);
    assert.deepEqual(
      compose.services[name].security_opt,
      config.services[name].security_opt ?? ['no-new-privileges:true'],
    );
    assert.deepEqual(
      compose.services[name].cap_drop,
      config.services[name].cap_drop ?? ['ALL'],
    );
    assert.equal(
      compose.services[name].read_only,
      config.services[name].read_only,
    );
  }
  assert.equal(compose.services.otelcol, undefined);
  assert.deepEqual(compose.networks, {
    api: {},
    backend: {},
    db: {},
    external: {},
    nginx: {},
    edge: {},
  });
  const aliases = ['app.local.test', 'login.localhost'];
  assert.deepEqual(compose.services.nginx.networks, {
    nginx: { aliases },
    external: { aliases },
    edge: { aliases },
    api: { aliases },
  });
  assert.deepEqual(compose.services.db.networks, ['db', 'backend']);
  assert.deepEqual(compose.secrets, {
    OAUTH2_PROXY_COOKIE_SECRET: {
      environment: 'OAUTH2_PROXY_COOKIE_SECRET',
    },
    VISAGE_EDGE_KEY: {
      environment: 'VISAGE_EDGE_KEY',
    },
    VISAGE_LOGIN_LOCALHOST_APP_CLIENT_SECRET: {
      environment: 'VISAGE_LOGIN_LOCALHOST_APP_CLIENT_SECRET',
    },
  });
});

test('writeComposeConfig keeps Dex writable when a public app needs no client secret', (t) => {
  const config = resolvedConfig(t, { client: { public: true } });
  writeComposeConfig(config);

  const { dex } = parse(readGenerated(config, config.files.compose)).services;
  assert.deepEqual(dex.secrets ?? [], []);
  assert.equal(dex.read_only, false);
});

test('writeComposeConfig declares environment-backed secrets used by services', (t) => {
  const config = resolvedConfig(t, {
    services: {
      api: {
        image: 'example/api',
        client: {},
        secrets: ['API_TOKEN', 'SHARED_TOKEN'],
      },
      worker: { image: 'example/worker', secrets: ['SHARED_TOKEN'] },
      browser: {
        image: 'example/browser',
        client: { id: 'browser', public: true },
      },
    },
  });
  writeComposeConfig(config);
  const compose = parse(readGenerated(config, config.files.compose));
  assert.deepEqual(compose.services.api.secrets, [
    'VISAGE_IDP_LOCALHOST_APP_CLIENT_SECRET',
    'API_TOKEN',
    'SHARED_TOKEN',
  ]);
  assert.deepEqual(compose.services.worker.secrets, ['SHARED_TOKEN']);
  assert.equal(compose.services.browser.secrets, undefined);
  assert.equal(compose.services.browser.read_only, true);
  assert.deepEqual(compose.secrets, {
    API_TOKEN: { environment: 'API_TOKEN' },
    SHARED_TOKEN: { environment: 'SHARED_TOKEN' },
    VISAGE_IDP_LOCALHOST_APP_CLIENT_SECRET: {
      environment: 'VISAGE_IDP_LOCALHOST_APP_CLIENT_SECRET',
    },
    VISAGE_EDGE_KEY: { environment: 'VISAGE_EDGE_KEY' },
    OAUTH2_PROXY_COOKIE_SECRET: { environment: 'OAUTH2_PROXY_COOKIE_SECRET' },
  });
});

test('writeComposeConfig preserves service logging overrides', (t) => {
  for (const telemetry of [false, true]) {
    const logging = { driver: 'local', options: { 'max-size': '10m' } };
    const config = resolvedConfig(t, {
      telemetry,
      services: {
        nginx: { logging },
        oauth2_proxy: { logging },
        dex: { logging },
        vite_loopback: { logging },
        otelcol: { logging },
        api: { image: 'example/api:test', logging },
      },
    });

    writeComposeConfig(config);

    const compose = parse(readGenerated(config, config.files.compose));
    for (const name of [
      'nginx',
      'oauth2_proxy',
      'dex',
      'vite_loopback',
      'otelcol',
      'api',
    ]) {
      assert.deepEqual(compose.services[name].logging, logging);
    }
  }
});

test('writeComposeConfig uses the configured Fluent address for logs and port publishing', (t) => {
  const config = resolvedConfig(t, {
    telemetry: { fluentd: '127.0.0.1:24225' },
  });
  writeComposeConfig(config);
  const compose = parse(readGenerated(config, config.files.compose));
  assert.deepEqual(compose.services.otelcol.ports, ['127.0.0.1:24225:24224']);
  for (const name of Object.keys(compose.services)) {
    assert.equal(
      compose.services[name].logging.options['fluentd-address'],
      '127.0.0.1:24225',
    );
  }
});

test('writeComposeConfig publishes only the collector logging port', (t) => {
  const config = resolvedConfig(t, {
    telemetry: {},
    services: {
      otelcol: {
        environment: { OTEL_EXPORTER_OTLP_ENDPOINT: 'grafana:4317' },
      },
      api: { image: 'example/api:test' },
    },
  });

  writeComposeConfig(config);

  const compose = parse(readGenerated(config, config.files.compose));
  for (const name of Object.keys(compose.services)) {
    assert.equal(compose.services[name].logging.driver, 'fluentd');
  }
  assert.equal(compose.services.otelcol.image, DockerImages.otelcol.image);
  assert.deepEqual(compose.services.otelcol.environment, {
    OTEL_EXPORTER_OTLP_ENDPOINT: 'grafana:4317',
  });
  assert.deepEqual(compose.services.otelcol.ports, ['127.0.0.1:24224:24224']);
  for (const name of ['dex', 'oauth2_proxy', 'vite_loopback']) {
    assert.equal(compose.services[name].ports, undefined);
  }
  assert.deepEqual(compose.services.otelcol.networks, ['otelcol']);
  assert.equal(compose.services.otelcol.restart, 'always');
  assert.partialDeepStrictEqual(compose.services.otelcol.volumes, [
    {
      type: 'bind',
      source: join(import.meta.dirname, '../otelcol'),
      target: '/etc/otelcol-contrib',
      read_only: true,
    },
  ]);
});

test('writeComposeConfig aliases public DNS names on each NGINX network', (t) => {
  const config = resolvedConfig(t, {
    host: 'app.test',
    client: { issuer: 'https://issuer.test' },
    services: {
      api: { host: 'api.test' },
      local: { host: '127.0.0.1' },
    },
  });
  writeComposeConfig(config);
  const compose = parse(readGenerated(config, config.files.compose));
  const aliases = ['app.test', 'api.test'];
  assert.deepEqual(compose.services.nginx.networks, {
    nginx: { aliases },
    api: { aliases },
    local: { aliases },
  });
});

test('writeComposeConfig omits managed Dex service for external IdPs', (t) => {
  const config = resolvedConfig(t, {
    host: 'localhost',
    client: { issuer: 'http://idp.localhost:5557/idp' },
    services: { whoami: { image: 'traefik/whoami' } },
  });

  writeComposeConfig(config);

  const compose = parse(readGenerated(config, config.files.compose));
  assert.equal(compose.services.dex, undefined);
  assert.deepEqual(compose.services.nginx.networks, { nginx: {}, whoami: {} });
});

test('writeComposeConfig omits public hosts, upstreams, and clients from services', (t) => {
  const config = resolvedConfig(t, {
    services: {
      api: {
        host: 'api.dev.test',
        client: { secret: 'api-secret' },
        upstream: { host: 'backend.internal', scheme: 'https' },
      },
    },
  });
  writeComposeConfig(config);
  const compose = parse(readGenerated(config, config.files.compose));
  assert.equal(compose.services.api.host, undefined);
  assert.equal(compose.services.api.upstream, undefined);
  assert.equal(compose.services.api.client, undefined);
});

test('writeDexConfig renders default OIDC, client, and session settings', (t) => {
  const config = resolvedConfig(t, { dex: { users: [] } });

  writeDexConfig(config);

  const dex = parse(readGenerated(config, './dex.yaml'));
  assert.equal(dex.issuer, 'https://idp.localhost:9443');
  assert.deepEqual(dex.connectors, [
    {
      type: 'oidc',
      grantTypes: ['urn:ietf:params:oauth:grant-type:token-exchange'],
      id: 'id-issuer',
      name: 'ID token issuer',
      config: {
        issuer: 'https://idp.localhost:9443',
        clientID: 'https://app.local.test:9443',
        rootCAs: ['/etc/ssl/certs/visage.pem'],
        userNameKey: 'sub',
        scopes: ['profile'],
      },
    },
    {
      type: 'oidc',
      grantTypes: ['urn:ietf:params:oauth:grant-type:token-exchange'],
      id: 'access-issuer',
      name: 'access token issuer',
      config: {
        issuer: 'https://idp.localhost:9443',
        clientID: 'https://app.local.test:9443',
        rootCAs: ['/etc/ssl/certs/visage.pem'],
        userNameKey: 'sub',
        scopes: ['profile'],
        getUserInfo: true,
      },
    },
  ]);
  assert.deepEqual(dex.expiry, {
    idTokens: '1m',
    refreshTokens: {
      reuseInterval: '1s',
      validIfNotUsedFor: '720h',
      absoluteLifetime: '720h',
    },
  });
  assert.deepEqual(dex.sessions, {
    absoluteLifetime: '720h',
    validIfNotUsedFor: '720h',
    ssoSharedWithDefault: 'all',
  });
  assert.deepEqual(dex.storage, { type: 'memory' });
  assert.deepEqual(dex.web, { http: '127.0.0.1:5556' });
  assert.deepEqual(dex.staticClients, [
    {
      id: 'https://app.local.test:9443',
      name: 'app',
      secret:
        '{{ file.Read "/run/secrets/VISAGE_IDP_LOCALHOST_APP_CLIENT_SECRET" }}',
      refreshTokenLifetime: 'session',
      postLogoutRedirectURIs: ['https://app.local.test:9443'],
      redirectURIs: ['https://app.local.test:9443/session/callback'],
    },
  ]);
  assert.equal(dex.enablePasswordDB, true);
});

test('writeDexConfig registers exchange audiences without callbacks or secrets', (t) => {
  const config = resolvedConfig(t, {
    dex: { users: [] },
    services: {
      reports: { upstream: { port: 8080, auth: { exchange: true } } },
    },
    remotes: { api: { auth: { exchange: true } } },
  });
  writeDexConfig(config);
  const dex = parse(readGenerated(config, config.files.dex));
  assert.deepEqual(dex.staticClients.slice(1), [
    {
      id: 'http://reports:8080',
      name: 'reports',
      public: true,
      trustedPeers: [config.app.client.id],
    },
    {
      id: 'https://api',
      name: 'api',
      public: true,
      trustedPeers: [config.app.client.id],
    },
  ]);
});

test('writeDexConfig registers confidential and public service clients', (t) => {
  const config = resolvedConfig(t, {
    dex: { users: [] },
    services: {
      grafana: {
        host: 'g.localhost',
        client: {
          id: 'metrics',
          secret: 'metrics-secret',
          redirectUri: 'https://g.localhost:9443/login/generic_oauth',
          postLogoutRedirectUri: 'https://g.localhost:9443/signed-out',
        },
      },
      worker: { client: {} },
      public_app: { client: { id: 'public-app', public: true } },
    },
  });
  writeDexConfig(config);
  const dex = parse(readGenerated(config, config.files.dex));
  assert.deepEqual(dex.staticClients.slice(1), [
    {
      id: 'metrics',
      name: 'metrics',
      secret:
        '{{ file.Read "/run/secrets/VISAGE_IDP_LOCALHOST_METRICS_CLIENT_SECRET" }}',
      trustedPeers: ['https://app.local.test:9443'],
      refreshTokenLifetime: 'session',
      redirectURIs: ['https://g.localhost:9443/login/generic_oauth'],
      postLogoutRedirectURIs: ['https://g.localhost:9443/signed-out'],
    },
    {
      id: 'public-app',
      name: 'public-app',
      public: true,
      trustedPeers: ['https://app.local.test:9443'],
      refreshTokenLifetime: 'session',
      redirectURIs: ['https://app.local.test:9443/session/callback'],
      postLogoutRedirectURIs: ['https://app.local.test:9443'],
    },
  ]);
});

test('writeDexConfig renders configured OAuth2 public client', (t) => {
  const config = resolvedConfig(t, {
    dex: { users: [] },
    client: { public: true },
  });

  writeDexConfig(config);

  const dex = parse(readGenerated(config, './dex.yaml'));
  assert.deepEqual(dex.staticClients, [
    {
      id: 'https://app.local.test:9443',
      name: 'app',
      public: true,
      refreshTokenLifetime: 'session',
      postLogoutRedirectURIs: ['https://app.local.test:9443'],
      redirectURIs: ['https://app.local.test:9443/session/callback'],
    },
  ]);
});

test('writeDexConfig renders configured expiry and sessions', (t) => {
  const config = resolvedConfig(t, {
    dex: {
      users: [],
      sessions: {
        absoluteLifetime: '8760h',
        validIfNotUsedFor: '8760h',
        ssoSharedWithDefault: 'all',
      },
      expiry: {
        idTokens: '10m',
        signingKeys: '6h',
        refreshTokens: {
          validIfNotUsedFor: '1h',
          absoluteLifetime: '8h',
          reuseInterval: '10s',
        },
      },
    },
  });

  writeDexConfig(config);

  const dex = parse(readGenerated(config, './dex.yaml'));
  assert.deepEqual(dex.sessions, {
    absoluteLifetime: '8760h',
    validIfNotUsedFor: '8760h',
    ssoSharedWithDefault: 'all',
  });
  assert.deepEqual(dex.expiry, {
    idTokens: '10m',
    signingKeys: '6h',
    refreshTokens: {
      validIfNotUsedFor: '1h',
      absoluteLifetime: '8h',
      reuseInterval: '10s',
    },
  });
});

test('writeDexConfig registers every callback for a shared client', (t) => {
  const config = resolvedConfig(t, {
    dex: { users: [] },
    client: {},
    services: {
      worker: {
        client: { redirectUri: undefined, postLogoutRedirectUri: undefined },
      },
      shared: {
        client: {
          redirectUri: 'https://auth.local.test:8443/session/callback',
          postLogoutRedirectUri: 'https://app.local.test:9443',
        },
      },
      reports: {
        client: {
          postLogoutRedirectUri: 'https://app.local.test:9443/reports/',
        },
      },
    },
  });
  writeDexConfig(config);
  const dex = parse(readGenerated(config, './dex.yaml'));
  assert.equal(dex.staticClients.length, 1);
  assert.deepEqual(dex.staticClients[0].redirectURIs, [
    'https://app.local.test:9443/session/callback',
    'https://auth.local.test:8443/session/callback',
  ]);
  assert.deepEqual(dex.staticClients[0].postLogoutRedirectURIs, [
    'https://app.local.test:9443',
    'https://app.local.test:9443/reports/',
  ]);
});

test('writeDexConfig uses the public IdP host and application callback', (t) => {
  const config = resolvedConfig(t, {
    dex: { users: [] },
    services: { dex: { host: 'idp.local.test' } },
  });
  writeDexConfig(config);
  const dex = parse(readGenerated(config, './dex.yaml'));
  assert.equal(dex.issuer, 'https://idp.local.test:9443');
  assert.deepEqual(dex.staticClients[0].redirectURIs, [
    'https://app.local.test:9443/session/callback',
  ]);
});

test('writeNginxAssets renders upstreams, auth, redirects, and headers', (t) => {
  const config = resolvedConfig(t, {
    telemetry: {},
    scopes: ['openid', 'email', 'offline_access'],
    remotes: {
      api: {
        port: 8080,
        prefix: '',
        locations: {
          '/': false,
          '/api/': {
            headers: {
              'X-Auth-Request-Groups': '$visage_groups',
              'X-Auth-Request-Preferred-Username': '$visage_preferred_username',
              'X-Service': 'api',
            },
            directives: {
              proxy_buffer_size: '16k',
              proxy_hide_header: ['X-A', 'X-B'],
            },
          },
          '/public/': {
            auth: { enabled: false },
            headers: {
              Host: 'public.internal',
            },
          },
        },
      },
    },
  });

  writeNginxAssets(config);

  const nginx = readGeneratedNginx(config, 'nginx.conf');
  assert.match(nginx, /events \{\}/);
  assert.match(
    nginx,
    /load_module \/usr\/lib\/nginx\/modules\/ngx_otel_module\.so;/,
  );
  assert.match(nginx, /include http\.d\/otel\.conf;/);
  assert.match(nginx, /listen 9443 ssl;/);
  assert.match(nginx, /server_name app\.local\.test;/);
  assert.match(nginx, /ssl_certificate\s+certs\/tls\.crt;/);
  assert.match(
    locationBlock(nginx, '/api/'),
    /otel_span_name "\$request_method \/api\/";/,
  );
  for (const path of ['/token', '/userinfo']) {
    assert.ok(
      locationBlock(nginx, '= ' + path).includes(
        `otel_span_name "$request_method ${path}";`,
      ),
    );
  }

  assert.match(nginx, /error_page 497 = @https_redirect;/);
  assert.match(nginx, /resolver 127\.0\.0\.11 ipv6=off;/);
  assert.match(nginx, /log_format access_log_format escape=json/);
  assert.ok(nginx.includes('"user.name":"$visage_user"'));
  assert.match(
    locationBlock(nginx, '/'),
    /proxy_set_header X-Auth-Request-Email \$visage_email;/,
  );
  assert.match(nginx, /map \$request_method \$csrf_method/);
  assert.match(nginx, /GET\s+safe;/);
  assert.match(nginx, /HEAD\s+safe;/);
  assert.match(nginx, /OPTIONS\s+safe;/);
  assert.match(
    nginx,
    /map "\$csrf_method:\$csrf_origin:\$csrf_referer" \$csrf_fallback/,
  );
  assert.ok(nginx.includes('"~^safe:.*:.*$"     allow;'));
  assert.match(nginx, /unsafe:match:match\s+allow;/);
  assert.match(nginx, /unsafe:match:absent\s+allow;/);
  assert.match(nginx, /unsafe:absent:match\s+allow;/);
  assert.ok(
    nginx.includes(
      'map "$request_method:$http_sec_fetch_mode:$http_sec_fetch_dest" $csrf_doc_nav',
    ),
  );
  assert.match(nginx, /GET:navigate:document\s+1;/);
  assert.ok(
    nginx.includes(
      'map "$http_sec_fetch_site:$csrf_doc_nav" $csrf_fetch_metadata',
    ),
  );
  assert.ok(nginx.includes('"~^(same-origin|none):(0|1)$" allow;'));
  assert.ok(nginx.includes('"~^(same-site|cross-site):1$" allow;'));
  assert.ok(nginx.includes('"~^(same-site|cross-site):0$" deny;'));
  assert.match(
    nginx,
    /map "\$csrf_fetch_metadata:\$csrf_fallback" \$csrf_reject/,
  );
  assert.match(nginx, /fallback:allow\s+0;/);
  assert.doesNotMatch(nginx, /map \.\.\.|\n\s+\.\.\./);
  assert.match(
    upstreamBlock(nginx, 'api'),
    /zone api 64k;\s+server api:8080 resolve;/,
  );

  const api = locationBlock(nginx, '/api/');
  assert.match(api, /otel_span_attr service\.peer\.name "api";/);
  assert.match(locationBlock(nginx, '/'), /otel_trace off;/);
  assert.match(
    api,
    /add_header Vary "Sec-Fetch-Site, Sec-Fetch-Mode, Sec-Fetch-Dest, Origin, Referer" always;/,
  );
  assert.match(api, /if \(\$csrf_rejected\) {\s+return 403;\s+}/);
  assert.match(api, /js_access visage\.session;/);
  assert.match(api, /proxy_set_header Cookie "";/);
  assert.match(api, /proxy_set_header X-Auth-Request-User "";/);
  assert.match(api, /proxy_set_header X-Auth-Request-Email "";/);
  assert.match(api, /proxy_set_header X-Auth-Request-Groups \$visage_groups;/);
  assert.match(
    api,
    /proxy_set_header X-Auth-Request-Preferred-Username \$visage_preferred_username;/,
  );
  assert.match(api, /proxy_set_header Authorization "";/);
  assert.match(api, /proxy_set_header Host api:8080;/);
  assert.match(api, /proxy_set_header X-Service api;/);
  assert.match(api, /proxy_buffer_size 16k;/);
  assert.match(api, /proxy_hide_header X-A;/);
  assert.match(api, /proxy_hide_header X-B;/);
  assert.match(api, /proxy_ssl_server_name on;/);
  assert.match(api, /proxy_ssl_name\s+api;/);
  assert.match(api, /proxy_pass https:\/\/api;/);

  const publicLocation = locationBlock(nginx, '/public/');
  assert.match(publicLocation, /otel_span_attr service\.peer\.name "api";/);
  assert.doesNotMatch(publicLocation, /csrf_/);
  assert.doesNotMatch(publicLocation, /add_header Vary/);
  assert.doesNotMatch(publicLocation, /js_access/);
  assert.doesNotMatch(publicLocation, /error_page\s+401/);
  assert.match(publicLocation, /proxy_set_header X-Auth-Request-User "";/);
  assert.match(publicLocation, /proxy_set_header Authorization "";/);
  assert.match(publicLocation, /proxy_set_header Host public\.internal;/);
  assert.doesNotMatch(publicLocation, /proxy_buffer_size/);
});

test('writeNginxAssets lets callers replace or remove the collector rewrite', (t) => {
  const custom = '^/otel/(.*)$ /custom/$1 break';
  for (const [rewrite, expected] of [
    [custom, [`rewrite ${custom};`]],
    [[], []],
  ] as const) {
    const config = resolvedConfig(t, {
      telemetry: true,
      services: {
        otelcol: { upstream: { prefix: '/otel', directives: { rewrite } } },
      },
    });
    writeNginxAssets(config);
    const nginx = readGeneratedNginx(config, 'nginx.conf');
    for (const path of ['= /otel', '/otel/']) {
      const location = locationBlock(nginx, path);
      assert.deepEqual(location.match(/\brewrite [^;]+;/g) ?? [], expected);
    }
  }
});

test('writeNginxAssets omits OpenTelemetry config when telemetry is disabled', (t) => {
  const config = resolvedConfig(t);

  writeNginxAssets(config);

  const nginx = readGeneratedNginx(config, 'nginx.conf');
  assert.doesNotMatch(nginx, /ngx_otel_module/);
  assert.doesNotMatch(nginx, /include http\.d\/otel\.conf;/);
  assert.doesNotMatch(nginx, /otel_span_name/);
  assert.doesNotMatch(nginx, /otel_span_attr/);
  assert.doesNotMatch(nginx, /otel_trace/);
});

test('writeNginxAssets scopes CSRF origin and referer checks to each public server', (t) => {
  const config = resolvedConfig(t, {
    services: {
      reports: { host: 'reports.local.test', upstream: { csrf: true } },
    },
  });
  writeNginxAssets(config);
  const nginx = readGeneratedNginx(config, 'nginx.conf');
  assert.ok(nginx.includes('map "$public_origin $http_origin" $csrf_origin'));
  assert.ok(nginx.includes('map "$public_origin $http_referer" $csrf_referer'));
  assert.ok(nginx.includes('"~*^([^ ]+) \\1$"'));
  assert.ok(nginx.includes('"~^([^ ]+) \\1(?:[/?#]|$)"'));
  const [, app, reports] = nginx.split('\n    server {');
  assert.ok(app.includes('set $public_origin https://app.local.test:9443;'));
  assert.ok(
    reports.includes('set $public_origin https://reports.local.test:9443;'),
  );
  for (const server of [app, reports]) {
    assert.ok(
      server.split('location ')[0].includes('set $csrf_rejected $csrf_reject;'),
    );
    assert.ok(locationBlock(server, '/').includes('if ($csrf_rejected)'));
  }
});

test('writeNginxAssets omits the default HTTPS port from CSRF checks, redirects, and Host', (t) => {
  const config = resolvedConfig(t, { port: 443 });
  writeNginxAssets(config);
  const nginx = readGeneratedNginx(config, 'nginx.conf');
  assert.ok(nginx.includes('if ($request_authority != app.local.test)'));
  assert.ok(nginx.includes('set $public_origin https://app.local.test;'));
  assert.ok(nginx.includes('return 301 https://app.local.test$request_uri;'));
  assert.match(
    locationBlock(nginx, '/'),
    /proxy_set_header Host app\.local\.test;/,
  );
});

test('writeNginxAssets rejects authority mismatches before proxying or HTTPS redirects', (t) => {
  const config = resolvedConfig(t, {
    services: { api: { host: 'api.local.test' } },
  });
  writeNginxAssets(config);
  const nginx = readGeneratedNginx(config, 'nginx.conf');
  assert.equal(
    nginx
      .match(/map [^\n]*\$request_authority\s*\{[^}]*\}/)?.[0]
      .replace(/\s+/g, ' '),
    'map "$http_host $request_port" $request_authority { "~^ " ""; "~ (?:443)?$" $host; default $host:$request_port; }',
  );
  const servers = nginx.split('\n    server {').slice(1);
  assert.equal(servers.length, 3);
  for (const [index, host] of config.hosts.entries()) {
    const server = servers[index];
    const guard = `if ($request_authority != ${host}:9443) { return 404; }`;
    const beforeLocations = server.slice(0, server.indexOf('location '));
    const redirect = locationBlock(server, '@https_redirect');
    assert.ok(beforeLocations.replace(/\s+/g, ' ').includes(guard));
    assert.ok(redirect.replace(/\s+/g, ' ').includes(guard));
    assert.ok(
      redirect.includes(`return 301 https://${host}:9443$request_uri;`),
    );
  }
});

test('writeNginxAssets renders WebSocket proxy policy only when enabled', (t) => {
  const config = resolvedConfig(t, {
    telemetry: {},
    remotes: {
      api: {
        prefix: '',
        locations: {
          '/': false,
          '/live/': { ws: true },
          '/plain/': {},
          '/disabled/': { ws: false },
        },
      },
    },
  });

  writeNginxAssets(config);

  const nginx = readGeneratedNginx(config, 'nginx.conf');
  const live = locationBlock(nginx, '/live/');
  assert.match(live, /otel_trace off;/);
  assert.doesNotMatch(live, /otel_span_name|otel_span_attr/);
  assert.match(live, /proxy_set_header Connection \$connection_upgrade;/);
  assert.match(live, /proxy_set_header Upgrade \$http_upgrade;/);
  assert.match(live, /proxy_http_version 1\.1;/);
  assert.match(live, /proxy_read_timeout 1h;/);
  assert.match(live, /proxy_connect_timeout 5s;/);
  assert.match(live, /proxy_send_timeout 5s;/);

  const plain = locationBlock(nginx, '/plain/');
  assert.doesNotMatch(plain, /otel_trace off;/);
  assert.match(plain, /otel_span_name/);
  assert.doesNotMatch(
    plain,
    /proxy_set_header Connection \$connection_upgrade;/,
  );
  assert.doesNotMatch(plain, /proxy_set_header Upgrade \$http_upgrade;/);
  assert.doesNotMatch(plain, /proxy_http_version 1\.1;/);
  assert.doesNotMatch(plain, /proxy_read_timeout 1h;/);
  assert.match(plain, /proxy_read_timeout 5s;/);

  const disabled = locationBlock(nginx, '/disabled/');
  assert.doesNotMatch(disabled, /otel_trace off;/);
  assert.match(disabled, /otel_span_name/);
  assert.doesNotMatch(
    disabled,
    /proxy_set_header Connection \$connection_upgrade;/,
  );
  assert.doesNotMatch(disabled, /proxy_set_header Upgrade \$http_upgrade;/);
  assert.doesNotMatch(disabled, /proxy_http_version 1\.1;/);
  assert.doesNotMatch(disabled, /proxy_read_timeout 1h;/);
});

test('writeNginxAssets keeps login endpoints public and protects sign-out', (t) => {
  const config = resolvedConfig(t, { dex: {} });

  writeNginxAssets(config);

  const nginx = readGeneratedNginx(config, 'nginx.conf');
  const dex = locationBlock(nginx.split('server_name idp.localhost;')[1], '/');
  const oauth2ProxyUpstream = upstreamBlock(nginx, 'oauth2_proxy');

  assert.match(oauth2ProxyUpstream, /server 127\.0\.0\.1:4180;/);
  assert.doesNotMatch(dex, /js_access/);
  assert.match(
    nginx,
    /limit_req_zone \$dex_password_limit_key zone=dex_password:1m rate=1r\/s;/,
  );
  assert.ok(
    nginx.includes(`
    map "$request_method:$uri" $dex_password_limit_key {
        default "";
        ~^POST:/auth/[^/]+/login$ $binary_remote_addr;
    }
    limit_req_zone $dex_password_limit_key zone=dex_password:1m rate=1r/s;

    upstream dex {`),
  );
  assert.match(dex, /limit_req zone=dex_password burst=5 nodelay;/);
  assert.match(dex, /limit_req_status 429;/);
  assert.match(dex, /proxy_set_header X-Auth-Request-User "";/);
  assert.match(dex, /proxy_set_header Authorization "";/);
  assert.doesNotMatch(dex, /csrf_/);
  assert.match(
    dex,
    /proxy_set_header Cookie dex_session=\$cookie_dex_session;/,
  );
  assert.match(nginx, /include \/etc\/nginx\/visage\/session\.conf;/);
  assert.match(nginx, /set \$oauth2_proxy_origin http:\/\/127\.0\.0\.1:4180;/);
  assert.ok(
    nginx.includes(
      'set $end_session_endpoint "https://idp.localhost:9443/logout";',
    ),
  );
  assert.ok(
    nginx.includes(
      'set $post_logout_redirect_uri "https://app.local.test:9443";',
    ),
  );
});

test('writeNginxAssets resolves Compose hostnames and keeps IP addresses static', (t) => {
  const config = resolvedConfig(t, {
    remotes: {
      backend: {
        host: 'backend',
        port: 8080,
      },
      fixed: {
        host: '192.0.2.1',
        port: 8080,
      },
    },
  });

  writeNginxAssets(config);

  const nginx = readGeneratedNginx(config, 'nginx.conf');
  assert.match(
    upstreamBlock(nginx, 'backend'),
    /zone backend 64k;\s+server backend:8080 resolve;/,
  );

  const dex = upstreamBlock(nginx, 'dex');
  assert.match(dex, /server 127\.0\.0\.1:5556;/);
  assert.doesNotMatch(dex, /zone|resolve/);

  const oauth2Proxy = upstreamBlock(nginx, 'oauth2_proxy');
  assert.match(oauth2Proxy, /server 127\.0\.0\.1:4180;/);
  assert.doesNotMatch(oauth2Proxy, /zone|resolve/);

  const fixed = upstreamBlock(nginx, 'fixed');
  assert.match(fixed, /server 192\.0\.2\.1:8080;/);
  assert.doesNotMatch(fixed, /zone|resolve/);
});

test('writeNginxAssets defaults external IdP sign-out to the issuer logout path', (t) => {
  const config = resolvedConfig(t, {
    client: { issuer: 'http://idp.localhost:5557/idp' },
  });

  writeNginxAssets(config);

  const nginx = readGeneratedNginx(config, 'nginx.conf');
  assert.ok(
    nginx.includes(
      'set $end_session_endpoint "http://idp.localhost:5557/idp/logout";',
    ),
  );
});

test('writeNginxAssets quotes external IdP sign-out redirects', (t) => {
  const config = resolvedConfig(t, {
    client: {
      issuer: 'http://idp.localhost:5557/idp',
      end_session_endpoint: 'https://login.example/sign-out',
    },
  });

  writeNginxAssets(config);

  const nginx = readGeneratedNginx(config, 'nginx.conf');
  assert.match(
    nginx,
    /set \$end_session_endpoint "https:\/\/login\.example\/sign-out";/,
  );
});

test('writeNginxAssets preserves browser host for the application upstream', (t) => {
  const config = resolvedConfig(t);

  writeNginxAssets(config);

  const nginx = readGeneratedNginx(config, 'nginx.conf');
  const root = locationBlock(nginx, '/');
  const app = upstreamBlock(nginx, 'app');

  assert.match(root, /if \(\$csrf_rejected\) {\s+return 403;\s+}/);
  assert.match(root, /proxy_set_header Host app\.local\.test:9443;/);
  assert.match(root, /js_access visage\.session;/);
  assert.doesNotMatch(root, /proxy_set_header Host host\.docker\.internal;/);
  assert.match(root, /proxy_set_header X-Auth-Request-User \$visage_user;/);
  assert.match(root, /proxy_set_header X-Auth-Request-Email "";/);
  assert.match(root, /proxy_set_header X-Auth-Request-Groups "";/);
  assert.match(root, /proxy_set_header X-Auth-Request-Preferred-Username "";/);
  assert.match(root, /proxy_set_header Authorization "";/);
  assert.match(root, /proxy_http_version 1\.1;/);
  assert.match(root, /proxy_read_timeout 1h;/);
  if (process.platform === 'linux') {
    assert.match(app, /server host\.docker\.internal:6173;/);
    assert.doesNotMatch(app, /resolve/);
  } else {
    assert.match(
      app,
      /zone app 64k;\s+server host\.docker\.internal:6173 resolve;/,
    );
  }
});

test('writeNginxAssets forwards the Vite edge key from njs', (t) => {
  const config = resolvedConfig(t);

  writeNginxAssets(config);

  const nginx = readGeneratedNginx(config, 'nginx.conf');
  const root = locationBlock(nginx, '/');
  assert.match(
    nginx,
    /load_module \/usr\/lib\/nginx\/modules\/ngx_http_js_module\.so;/,
  );
  assert.match(
    nginx,
    /js_import edge_key from \/etc\/nginx\/visage\/edge-key\.js;/,
  );
  assert.match(nginx, /js_shared_dict_zone zone=edge_key:32k;/);
  assert.match(nginx, /js_set \$edge_key edge_key;/);
  assert.doesNotMatch(nginx, /csrf_referer_origin/);
  assert.match(
    root,
    new RegExp(`proxy_set_header ${VisageEdgeKeyHeader} \\$edge_key;`),
  );
  assert.doesNotMatch(root, /edge-key/);
});

test('writeNginxAssets renders external HTTPS upstreams with SNI and certificate verification', (t) => {
  const config = resolvedConfig(t, {
    remotes: { api: { host: 'api.example.test' } },
  });

  writeNginxAssets(config);

  const nginx = readGeneratedNginx(config, 'nginx.conf');
  assert.match(
    upstreamBlock(nginx, 'api'),
    /zone api 64k;\s+server api\.example\.test:443 resolve;/,
  );

  const [, server] = nginx.split('\n    server {');
  assert.match(
    server,
    /proxy_ssl_trusted_certificate \/etc\/ssl\/certs\/ca-certificates\.crt;/,
  );
  assert.match(
    server,
    /proxy_ssl_conf_command\s+VerifyCAFile \/etc\/ssl\/certs\/ca-certificates\.crt;/,
  );
  assert.match(
    server,
    /proxy_ssl_conf_command\s+VerifyCAFile \/etc\/nginx\/certs\/ca\.crt;/,
  );
  assert.match(server, /proxy_ssl_verify\s+on;/);
  assert.match(server, /proxy_ssl_verify_depth\s+3;/);

  const api = locationBlock(nginx, '/api/');
  assert.match(locationBlock(nginx, '= /api'), /proxy_pass https:\/\/api;/);
  assert.match(api, /js_access visage\.session;/);
  assert.match(api, /proxy_set_header Host api\.example\.test;/);
  assert.match(api, /proxy_set_header Authorization "";/);
  assert.match(api, /proxy_ssl_server_name on;/);
  assert.match(api, /proxy_ssl_name\s+api\.example\.test;/);
  assert.doesNotMatch(
    api,
    /proxy_ssl_(trusted_certificate|conf_command|verify)/,
  );
  assert.match(api, /proxy_pass https:\/\/api;/);
});

test('writeNginxAssets renders explicit remote locations as written with an empty prefix', (t) => {
  const config = resolvedConfig(t, {
    remotes: {
      'example.test': {
        prefix: '',
        locations: { '/path/': true, '= /path': true },
      },
    },
  });

  writeNginxAssets(config);

  const nginx = readGeneratedNginx(config, 'nginx.conf');
  for (const path of ['/path/', '= /path']) {
    assert.match(
      locationBlock(nginx, path),
      /proxy_pass https:\/\/example\.test;/,
    );
  }
  assert.doesNotMatch(nginx, /location \/example\.test/);
  assert.equal(locationCount(nginx.split('\n    server {')[1], '/'), 1);
});

test('writeNginxAssets proxies the bare remote prefix and its subtree', (t) => {
  for (const route of [
    { prefix: '/path' },
    { prefix: '/path/' },
    { prefix: '/path/', locations: { '/': true } },
  ]) {
    const config = resolvedConfig(t, {
      remotes: { 'example.test': { ...route, auth: { forward: 'access' } } },
    });

    writeNginxAssets(config);

    const nginx = readGeneratedNginx(config, 'nginx.conf');
    assert.equal(locationCount(nginx, '/path//'), 0);
    for (const path of ['= /path', '/path/']) {
      const location = locationBlock(nginx, path);
      assert.match(location, /proxy_pass https:\/\/example\.test;/);
      assert.match(
        location,
        /proxy_set_header Authorization \$visage_authorization;/,
      );
      assert.doesNotMatch(location, /\brewrite\b/);
    }
  }
});

test('writeNginxAssets requests the remote origin as the exchange audience', (t) => {
  const config = resolvedConfig(t, {
    remotes: {
      api: { host: 'api.example.org', port: 8443, auth: { exchange: true } },
    },
  });
  writeNginxAssets(config);
  const nginx = readGeneratedNginx(config, 'nginx.conf');
  assert.ok(
    locationBlock(nginx, '/api/').includes(
      'set $exchange_scope "audience:server:client_id:https://api.example.org:8443";',
    ),
  );
});

test('writeNginxAssets sends an audience parameter to external issuers without Dex settings', (t) => {
  const config = resolvedConfig(t, {
    client: {
      issuer: 'https://idp.example.org',
      token: 'https://idp.example.org/token',
    },
    services: {
      reports: {
        client: { id: 'reports&charts' },
        upstream: { auth: { exchange: true } },
      },
    },
    remotes: { api: { auth: { exchange: true } } },
  });
  writeNginxAssets(config);
  const nginx = readGeneratedNginx(config, 'nginx.conf');
  assert.ok(
    locationBlock(nginx, '/reports/').includes(
      'set $exchange_params "audience=reports%26charts";',
    ),
  );
  assert.ok(
    locationBlock(nginx, '/api/').includes(
      'set $exchange_params "audience=https%3A%2F%2Fapi";',
    ),
  );
  assert.doesNotMatch(nginx, /\$exchange_scope|connector_id/);
});

test('writeNginxAssets exchanges session tokens for the registered service audience', (t) => {
  const config = resolvedConfig(t, {
    client: { id: 'web' },
    services: {
      api: {
        client: { id: 'https://api.example.org/reports' },
        upstream: {
          auth: { exchange: true },
          locations: {
            '/': true,
            '/access': { auth: { exchange: 'access', forward: 'id' } },
            '/session': { auth: { exchange: false, forward: 'access' } },
            '/off': { auth: { forward: false } },
          },
        },
      },
    },
  });
  writeNginxAssets(config);
  const nginx = readGeneratedNginx(config, 'nginx.conf');
  const api = locationBlock(nginx, '/api/');
  assert.ok(api.includes('js_access visage.exchange;'));
  assert.ok(api.includes('set $session_client_id "web";'));
  assert.ok(
    api.includes(
      'set $session_client_secret_file "/run/secrets/VISAGE_IDP_LOCALHOST_WEB_CLIENT_SECRET";',
    ),
  );
  assert.ok(
    api.includes('set $exchange_endpoint "http://127.0.0.1:5556/token";'),
  );
  assert.ok(
    api.includes(
      'set $exchange_scope "audience:server:client_id:https://api.example.org/reports";',
    ),
  );
  assert.ok(api.includes('set $exchange_params "connector_id=id-issuer";'));
  assert.ok(api.includes('set $visage_exchange id;'));
  assert.ok(api.includes('set $visage_forward access;'));
  assert.ok(api.includes('proxy_pass http://api;'));

  const access = locationBlock(nginx, '/api/access');
  assert.ok(access.includes('js_access visage.exchange;'));
  assert.ok(
    access.includes('set $exchange_params "connector_id=access-issuer";'),
  );
  assert.ok(access.includes('set $visage_exchange access;'));
  assert.ok(access.includes('set $visage_forward id;'));
  assert.ok(
    access.includes('proxy_set_header Authorization $visage_authorization;'),
  );

  const session = locationBlock(nginx, '/api/session');
  assert.ok(session.includes('js_access visage.session;'));
  assert.ok(session.includes('set $visage_forward access;'));
  const off = locationBlock(nginx, '/api/off');
  assert.ok(off.includes('js_access visage.session;'));
  assert.ok(off.includes('proxy_set_header Authorization "";'));
});

test('writeNginxAssets omits proxy_pass for a location with js_content', (t) => {
  const config = resolvedConfig(t, {
    remotes: {
      api: {
        locations: {
          '/local': { directives: { js_content: 'handler' } },
          '/remote': true,
        },
      },
    },
  });
  writeNginxAssets(config);
  const nginx = readGeneratedNginx(config, 'nginx.conf');
  const local = locationBlock(nginx, '/api/local');
  assert.match(local, /js_content handler;/);
  assert.doesNotMatch(local, /proxy_pass/);
  assert.match(
    locationBlock(nginx, '/api/remote'),
    /proxy_pass https:\/\/api;/,
  );
});

test('writeNginxAssets resolves automatic token forwarding by upstream kind', (t) => {
  const config = resolvedConfig(t, {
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

  writeNginxAssets(config);

  const nginx = readGeneratedNginx(config, 'nginx.conf');
  const api = locationBlock(nginx, '/api/');
  const external = locationBlock(nginx, '/external/');
  assert.match(api, /proxy_set_header Authorization \$visage_authorization;/);
  assert.doesNotMatch(api, /proxy_set_header Authorization "";/);
  assert.match(api, /set \$visage_forward id;/);
  assert.match(
    external,
    /proxy_set_header Authorization \$visage_authorization;/,
  );
  assert.doesNotMatch(external, /proxy_set_header Authorization "";/);
  assert.match(external, /set \$visage_forward access;/);
});

test('writeNginxAssets supports explicit access-token forwarding', (t) => {
  const config = resolvedConfig(t, {
    remotes: {
      api: {
        port: 8080,
        prefix: '',
        locations: {
          '/': false,
          '/api/': {
            auth: { forward: 'access' },
          },
        },
      },
    },
  });

  writeNginxAssets(config);

  const nginx = readGeneratedNginx(config, 'nginx.conf');
  const api = locationBlock(nginx, '/api/');
  assert.match(api, /proxy_set_header Authorization \$visage_authorization;/);
  assert.doesNotMatch(api, /proxy_set_header Authorization "";/);
  assert.match(api, /set \$visage_forward access;/);
});

test('writeNginxAssets does not duplicate root locations for root external IdP issuers', (t) => {
  const config = resolvedConfig(t, {
    client: {
      issuer: 'https://idp.example.test',
    },
  });

  writeNginxAssets(config);

  const nginx = readGeneratedNginx(config, 'nginx.conf');
  assert.equal(locationCount(nginx, '/'), 1);
  assert.doesNotMatch(nginx, /proxy_pass https:\/\/idp;/);
});

test('writeNginxAssets enables instrumentation for telemetry options', (t) => {
  for (const [telemetry, enabled] of [
    [undefined, false],
    [false, false],
    [true, true],
    [{}, true],
  ] as const) {
    const config = resolvedConfig(t, { telemetry });
    writeNginxAssets(config);
    const nginx = readGeneratedNginx(config, 'nginx.conf');
    assert.equal(nginx.includes('ngx_otel_module.so'), enabled);
  }
});

test('writeNginxAssets matches the configured cookie name literally for the session middleware', (t) => {
  const config = resolvedConfig(t, { cookie: { name: 'app.session+' } });
  writeNginxAssets(config);

  const nginx = readGeneratedNginx(config, 'nginx.conf');
  assert.ok(nginx.includes('set $session_cookie_name "__Host-app.session+";'));
});

test('writeNginxAssets isolates Dex public-host routes from application authentication', (t) => {
  const config = resolvedConfig(t, {
    services: { dex: { host: 'idp.local.test' } },
  });
  writeNginxAssets(config);
  const nginx = readGeneratedNginx(config, 'nginx.conf');
  const [, app, idp] = nginx.split('\n    server {');
  assert.match(app, /server_name app\.local\.test;/);
  assert.match(app, /include \/etc\/nginx\/visage\/session\.conf;/);
  assert.doesNotMatch(app, /location \/dex\//);
  assert.match(idp, /server_name idp\.local\.test;/);
  assert.match(idp, /location \/ \{/);
  assert.match(idp, /proxy_pass http:\/\/dex;/);
  assert.match(
    idp,
    /proxy_set_header Cookie dex_session=\$cookie_dex_session;/,
  );
  assert.doesNotMatch(
    idp,
    /visage\.session|session\.conf|if \(\$csrf_rejected\)/,
  );
  assert.match(app, /idp\.local\.test:9443\/logout/);
});

test('writeNginxAssets separates service public hosts from backend TLS names', (t) => {
  const config = resolvedConfig(t, {
    services: {
      api: {
        host: 'api.dev.test',
        upstream: { host: 'backend.internal', scheme: 'https' },
      },
    },
  });
  writeNginxAssets(config);
  const nginx = readGeneratedNginx(config, 'nginx.conf');
  assert.match(nginx, /server_name api\.dev\.test;/);
  assert.match(
    upstreamBlock(nginx, 'api'),
    /server backend\.internal:443 resolve;/,
  );
  const [, , server] = nginx.split('\n    server {');
  const api = locationBlock(server, '/');
  assert.match(api, /proxy_ssl_name\s+backend\.internal;/);
  assert.match(server, /proxy_ssl_verify\s+on;/);
  assert.doesNotMatch(api, /js_access visage\.session;/);
});

test('writeOauth2ProxyConfig binds to the configured upstream host and port', (t) => {
  const config = resolvedConfig(t, {
    services: { oauth2_proxy: { upstream: { host: '127.0.0.3', port: 4182 } } },
  });
  writeOauth2ProxyConfig(config);
  const proxy = parseKeyValueConfig(
    readGenerated(config, config.files.oauth2Proxy),
  );
  assert.equal(proxy.http_address, '127.0.0.3:4182');
});

test('writeOauth2ProxyConfig renders the default reverse proxy settings', (t) => {
  const config = resolvedConfig(t);

  writeOauth2ProxyConfig(config);

  const oauth2Proxy = parseKeyValueConfig(
    readGenerated(config, './oauth2-proxy.toml'),
  );
  assert.equal(oauth2Proxy.http_address, '127.0.0.1:4180');
  assert.equal(oauth2Proxy.proxy_prefix, undefined);
  assert.equal(oauth2Proxy.metrics_address, '0.0.0.0:4181');
  assert.equal(oauth2Proxy.logging_local_time, false);
  assert.deepEqual(oauth2Proxy.trusted_proxy_ips, ['127.0.0.1']);
  assert.equal(oauth2Proxy.set_xauthrequest, true);
  assert.equal(oauth2Proxy.set_authorization_header, true);
  assert.equal(oauth2Proxy.pass_access_token, true);
  assert.equal(oauth2Proxy.upstreams, undefined);
});

test('writeOauth2ProxyConfig configures the confidential client for managed Dex', (t) => {
  const config = resolvedConfig(t);

  writeOauth2ProxyConfig(config);

  const oauth2Proxy = parseKeyValueConfig(
    readGenerated(config, './oauth2-proxy.toml'),
  );
  assert.equal(oauth2Proxy.code_challenge_method, 'S256');
  assert.equal(oauth2Proxy.oidc_issuer_url, 'https://idp.localhost:9443');
  assert.equal(oauth2Proxy.skip_oidc_discovery, true);
  assert.equal(oauth2Proxy.login_url, 'https://idp.localhost:9443/auth');
  assert.equal(oauth2Proxy.redeem_url, 'http://127.0.0.1:5556/token');
  assert.equal(oauth2Proxy.oidc_jwks_url, 'http://127.0.0.1:5556/keys');
  assert.equal(
    oauth2Proxy.redirect_url,
    'https://app.local.test:9443/session/callback',
  );
  assert.equal(oauth2Proxy.client_id, 'https://app.local.test:9443');
  assert.equal(oauth2Proxy.client_secret, undefined);
  assert.equal(
    oauth2Proxy.client_secret_file,
    '/run/secrets/VISAGE_IDP_LOCALHOST_APP_CLIENT_SECRET',
  );
  assert.equal(oauth2Proxy.oidc_email_claim, 'sub');
  assert.deepEqual(oauth2Proxy.email_domains, ['*']);
  assert.equal(oauth2Proxy.scope, 'openid offline_access');
  assert.deepEqual(oauth2Proxy.whitelist_domains, [
    'app.local.test',
    'app.local.test:9443',
    'idp.localhost:9443',
  ]);
});

test('writeOauth2ProxyConfig uses the default cookie policy and Compose secret', (t) => {
  const config = resolvedConfig(t);

  writeOauth2ProxyConfig(config);

  const oauth2Proxy = parseKeyValueConfig(
    readGenerated(config, './oauth2-proxy.toml'),
  );
  assert.equal(oauth2Proxy.cookie_secret, undefined);
  assert.equal(
    oauth2Proxy.cookie_secret_file,
    '/run/secrets/OAUTH2_PROXY_COOKIE_SECRET',
  );
  assert.equal(oauth2Proxy.cookie_name, '__Host-sess');
  assert.equal(oauth2Proxy.cookie_expire, '720h');
  assert.equal(oauth2Proxy.cookie_refresh, '30s');
  assert.equal(oauth2Proxy.cookie_httponly, true);
  assert.equal(oauth2Proxy.cookie_secure, true);
  assert.equal(oauth2Proxy.cookie_samesite, 'lax');
  assert.equal(oauth2Proxy.cookie_csrf_per_request, true);
  assert.equal(oauth2Proxy.cookie_csrf_per_request_limit, '16');
  assert.equal(oauth2Proxy.cookie_path, '/');
});

test('writeOauth2ProxyConfig exposes telemetry metrics to the collector', (t) => {
  const config = resolvedConfig(t, { telemetry: {} });

  writeOauth2ProxyConfig(config);

  const oauth2Proxy = parseKeyValueConfig(
    readGenerated(config, './oauth2-proxy.toml'),
  );
  assert.equal(oauth2Proxy.metrics_address, '0.0.0.0:4181');
});

test('writeOauth2ProxyConfig renders configured OAuth2 public client', (t) => {
  const config = resolvedConfig(t, {
    scopes: ['openid', 'email', 'profile', 'offline_access'],
    client: { public: true },
  });

  writeOauth2ProxyConfig(config);

  const oauth2Proxy = parseKeyValueConfig(
    readGenerated(config, './oauth2-proxy.toml'),
  );
  assert.equal(oauth2Proxy.client_secret, undefined);
  assert.equal(oauth2Proxy.client_secret_file, '/dev/null');
  assert.equal(oauth2Proxy.code_challenge_method, 'S256');
  assert.equal(oauth2Proxy.oidc_email_claim, 'email');
  assert.equal(oauth2Proxy.scope, 'openid email profile offline_access');
  assert.deepEqual(oauth2Proxy.email_domains, ['*']);
});

test('writeOauth2ProxyConfig enables discovery for external IdPs by default', (t) => {
  const config = resolvedConfig(t, {
    client: {
      issuer: 'http://idp.localhost:5557/idp',
    },
  });

  writeOauth2ProxyConfig(config);

  const oauth2Proxy = parseKeyValueConfig(
    readGenerated(config, './oauth2-proxy.toml'),
  );
  assert.equal(oauth2Proxy.oidc_issuer_url, 'http://idp.localhost:5557/idp');
  assert.equal(oauth2Proxy.skip_oidc_discovery, undefined);
  assert.equal(oauth2Proxy.login_url, undefined);
  assert.equal(oauth2Proxy.redeem_url, undefined);
  assert.equal(oauth2Proxy.oidc_jwks_url, undefined);
  assert.equal(oauth2Proxy.oidc_enabled_signing_algs, undefined);
});

test('writeOauth2ProxyConfig whitelists external IdP end-session redirects', (t) => {
  const config = resolvedConfig(t, {
    client: {
      issuer: 'http://idp.localhost:5557/idp',
      end_session_endpoint: 'http://idp.localhost:5557/idp/logout',
    },
  });

  writeOauth2ProxyConfig(config);

  const oauth2Proxy = parseKeyValueConfig(
    readGenerated(config, './oauth2-proxy.toml'),
  );
  assert.deepEqual(oauth2Proxy.whitelist_domains, [
    'app.local.test',
    'app.local.test:9443',
    'idp.localhost:5557',
  ]);
});

test('writeOauth2ProxyConfig keeps discovery for incomplete external endpoints', (t) => {
  const config = resolvedConfig(t, {
    client: {
      issuer: 'https://idp.example',
      authorization: 'https://login.example/authorize',
    },
  });
  writeOauth2ProxyConfig(config);
  const proxy = parseKeyValueConfig(
    readGenerated(config, './oauth2-proxy.toml'),
  );
  assert.equal(proxy.skip_oidc_discovery, undefined);
  assert.equal(proxy.login_url, undefined);
  assert.equal(proxy.redeem_url, undefined);
  assert.equal(proxy.oidc_jwks_url, undefined);
});

test('writeOauth2ProxyConfig renders configured external IdP endpoints', (t) => {
  const config = resolvedConfig(t, {
    client: {
      issuer: 'http://idp.localhost:5557/idp',
      authorization: 'https://login.example/authorize',
      token: 'https://tokens.example/token',
      jwks: 'https://keys.example/jwks',
    },
  });

  writeOauth2ProxyConfig(config);

  const oauth2Proxy = parseKeyValueConfig(
    readGenerated(config, './oauth2-proxy.toml'),
  );
  assert.equal(oauth2Proxy.oidc_issuer_url, 'http://idp.localhost:5557/idp');
  assert.equal(oauth2Proxy.skip_oidc_discovery, true);
  assert.equal(oauth2Proxy.login_url, 'https://login.example/authorize');
  assert.equal(oauth2Proxy.redeem_url, 'https://tokens.example/token');
  assert.equal(oauth2Proxy.oidc_jwks_url, 'https://keys.example/jwks');
});

test('writeOauth2ProxyConfig renders configured cookie policy', (t) => {
  const config = resolvedConfig(t, {
    cookie: {
      name: 'custom',
      expire: '30m',
      refresh: '5m',
      domains: ['.local.test'],
      path: '/app/',
    },
  });

  writeOauth2ProxyConfig(config);

  const oauth2Proxy = parseKeyValueConfig(
    readGenerated(config, './oauth2-proxy.toml'),
  );
  assert.equal(oauth2Proxy.cookie_name, 'custom');
  assert.equal(oauth2Proxy.cookie_expire, '30m');
  assert.equal(oauth2Proxy.cookie_refresh, '5m');
  assert.equal(oauth2Proxy.cookie_httponly, true);
  assert.equal(oauth2Proxy.cookie_secure, true);
  assert.equal(oauth2Proxy.cookie_samesite, 'lax');
  assert.deepEqual(oauth2Proxy.cookie_domains, ['.local.test']);
  assert.equal(oauth2Proxy.cookie_path, '/app/');
});

test('writeOauth2ProxyConfig uses the resolved callback URL', (t) => {
  const callback = 'https://auth.local.test:8443/session/callback';
  const config = resolvedConfig(t, { client: { redirectUri: callback } });
  writeOauth2ProxyConfig(config);
  const proxy = parseKeyValueConfig(
    readGenerated(config, './oauth2-proxy.toml'),
  );
  assert.equal(proxy.redirect_url, callback);
});

test('writeOauth2ProxyConfig uses the public IdP host with host-only application cookies', (t) => {
  const config = resolvedConfig(t, {
    services: { dex: { host: 'idp.local.test' } },
  });
  writeOauth2ProxyConfig(config);
  const oauth2 = readGenerated(config, './oauth2-proxy.toml');
  assert.match(oauth2, /oidc_issuer_url = "https:\/\/idp\.local\.test:9443"/);
  assert.match(
    oauth2,
    /whitelist_domains = \["app\.local\.test", "app\.local\.test:9443", "idp\.local\.test:9443"\]/,
  );
  assert.doesNotMatch(oauth2, /cookie_domains/);
});
