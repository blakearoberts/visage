import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { parse } from 'yaml';

import type {
  VisageDexExpiry,
  VisageDexOptions,
  VisageDexSessions,
  VisageDexUser,
  VisageMount,
  VisageOIDCClient,
  VisageOptions,
  VisageProxyPolicy,
  VisageService,
  VisageUpstream,
} from './types.ts';

type ResolvedCookiePolicy = {
  readonly cookie_name: string;
  readonly cookie_expire: string;
  readonly cookie_refresh: string;
  readonly cookie_domains?: readonly string[];
  readonly cookie_path: string;
};

type ResolvedClient = {
  // identity configuration (registered)
  readonly id: string;
  readonly name: string;

  // issuer configuration (discoverable)
  readonly issuer: string;
  readonly authorization?: string;
  readonly token?: string;
  readonly jwks?: string;
  readonly end_session_endpoint?: string;

  // workload configuration (registered)
  readonly public: boolean;
  readonly secret?: string;
  readonly redirectUris: string[];
  readonly postLogoutRedirectUris: string[];
};

type ResolvedVisageOptions = {
  readonly dir: string;
  readonly host: string;
  readonly port: number;
  readonly telemetry: false | { readonly fluentd: string };
  readonly cookie: ResolvedCookiePolicy;
  readonly scopes: readonly string[];
  readonly client: ResolvedClient;
  readonly dex?: Required<VisageDexOptions>;
  readonly secrets: { readonly [name: string]: string };
  readonly services: {
    readonly [name: string]: VisageService & {
      readonly upstream?: ResolvedUpstream;
      readonly client?: ResolvedClient;
    };
  };
  readonly remotes: { readonly [name: string]: ResolvedUpstream };
};

type ResolvedDexConfig = {
  readonly issuer: string;
  readonly storage: { readonly type: 'memory' };
  readonly web: { readonly http: string };
  readonly oauth2: { readonly skipApprovalScreen: true };
  readonly staticClients: readonly {
    readonly id: string;
    readonly name: string;
    readonly public?: true;
    readonly secret?: string;
    readonly trustedPeers?: readonly string[];
    readonly refreshTokenLifetime?: 'session';
    readonly postLogoutRedirectURIs?: readonly string[];
    readonly redirectURIs?: readonly string[];
  }[];
  readonly enablePasswordDB: true;
  readonly expiry: VisageDexExpiry;
  readonly sessions: VisageDexSessions;
  readonly users: readonly Required<VisageDexUser>[];
};

type ResolvedProxyPolicy = {
  readonly ws: boolean;
  readonly auth: {
    readonly enabled: boolean;
    readonly exchange: false | 'id' | 'access';
    readonly forward: false | 'id' | 'access';
  };
  readonly csrf: boolean;
  readonly headers: { readonly [name: string]: string };
  readonly directives: { readonly [name: string]: readonly string[] };
};

type ResolvedUpstream = {
  readonly client?: ResolvedClient;
  readonly scheme: 'http' | 'https';
  readonly host: string;
  readonly port: number;
  readonly locations: { readonly [path: string]: ResolvedProxyPolicy };
  readonly http?: string;
};

type ResolvedService = Omit<VisageService, 'client' | 'mounts'> & {
  readonly volumes: readonly {
    readonly type: 'bind' | 'volume' | 'tmpfs';
    readonly target: string;
    readonly source?: string;
    readonly read_only?: boolean;
    readonly tmpfs?: { readonly mode?: number };
  }[];
  readonly upstream?: ResolvedUpstream;
  readonly client?: ResolvedClient;
};

export type VisageConfig = {
  readonly hosts: string[];
  readonly package: string;
  readonly telemetry: boolean;
  readonly secrets: { readonly [name: string]: string };
  readonly cache: string;
  readonly files: {
    readonly compose: string;
    readonly dex: string;
    readonly oauth2Proxy: string;
    readonly nginx: string;
  };

  readonly app: {
    readonly host: string;
    readonly port: number;
    readonly client: ResolvedClient;
    readonly cookie: ResolvedCookiePolicy;
    readonly scopes: readonly string[];
    readonly upstream: ResolvedUpstream;
  };
  readonly dex?: ResolvedDexConfig;
  readonly services: { readonly [name: string]: ResolvedService };
  readonly remotes: { readonly [name: string]: ResolvedUpstream };
};

export const VisageEdgeKeyHeader = 'X-Visage-Edge-Key';

export const DockerImages = parse(
  readFileSync(
    new URL('../docker-compose.images.yml', import.meta.url),
    'utf8',
  ),
).services as { readonly [name: string]: { readonly image: string } };

const BaseAppUpstream = {
  host: 'host.docker.internal',
  scheme: 'http',
  prefix: '',
  headers: {
    [VisageEdgeKeyHeader]: '$edge_key',
    'X-Auth-Request-User': '$visage_user',
  },
  auth: { enabled: true, forward: false },
  csrf: true,
  ws: true,
} as const satisfies VisageUpstream;

const SsrAppUpstream = {
  http: 'js_import render from /etc/nginx/visage/render.js;',
  locations: {
    '/': true,
    '= /': {
      ws: false,
      directives: {
        js_content: 'render',
        subrequest_output_buffer_size: '256k',
      },
    },
    '= /index.html': {
      ws: false,
      auth: { enabled: false },
      csrf: false,
      directives: {
        internal: '',
        proxy_pass_request_headers: 'off',
        proxy_pass_request_body: 'off',
      },
      headers: {
        'Content-Length': '""',
        'X-Auth-Request-User': '""',
        'X-Auth-Request-Email': '""',
      },
    },
  },
} as const satisfies VisageUpstream;

const BaseServiceDex = {
  host: 'idp.localhost',
  image: DockerImages.dex.image,
  read_only: false,
  command: ['dex', 'serve', '/etc/dex/dex.yaml'],
  mounts: {
    '/etc/dex/dex.yaml': { bind: '.visage/dex.yaml', read_only: true },
  },
  environment: { DEX_SESSIONS_ENABLED: 'true' },
  network_mode: 'service:nginx',
  restart: 'always',
  upstream: {
    host: '127.0.0.1',
    scheme: 'http',
    port: 5556,
    prefix: '',
    http: `
      map "$request_method:$uri" $dex_password_limit_key {
          default "";
          ~^POST:/auth/[^/]+/login$ $binary_remote_addr;
      }
      limit_req_zone $dex_password_limit_key zone=dex_password:1m rate=1r/s;
    `,
    locations: {
      '/': true,
      '= /token': { headers: { Authorization: '$http_authorization' } },
      '= /userinfo': { headers: { Authorization: '$http_authorization' } },
    },
    headers: { Cookie: 'dex_session=$cookie_dex_session' },
    auth: { enabled: false, forward: false },
    csrf: false,
    directives: {
      limit_req: ['zone=dex_password burst=5 nodelay'],
      limit_req_status: ['429'],
    },
  },
} as const satisfies VisageService;

const BaseServiceNginx = {
  client: { redirectUri: undefined, postLogoutRedirectUri: undefined },
  secrets: ['VISAGE_EDGE_KEY'],
  image: DockerImages.nginx.image,
  extra_hosts: ['host.docker.internal:host-gateway'],
  restart: 'always',
  upstream: false,
  user: `${process.getuid?.() ?? 101}:${process.getgid?.() ?? 101}`,
  environment: {
    OTEL_EXPORTER_OTLP_ENDPOINT: 'http://otelcol:4317',
    OTEL_SERVICE_NAME: 'nginx',
  },
  mounts: {
    '/etc/nginx/certs': { bind: '.visage/nginx/certs', read_only: true },
    '/etc/nginx/nginx.conf': {
      bind: '.visage/nginx/nginx.conf',
      read_only: true,
    },
    '/etc/nginx/http.d': { mode: 0o1777 },
    '/var/cache/nginx': { mode: 0o1777 },
  },
} as const satisfies VisageService;

const BaseServiceOAuth2Proxy = {
  client: { redirectUri: undefined, postLogoutRedirectUri: undefined },
  secrets: ['OAUTH2_PROXY_COOKIE_SECRET'],
  image: DockerImages.oauth2_proxy.image,
  command: ['--config', '/etc/oauth2-proxy/config.toml'],
  mounts: {
    '/etc/oauth2-proxy/config.toml': {
      bind: '.visage/oauth2-proxy.toml',
      read_only: true,
    },
  },
  network_mode: 'service:nginx',
  restart: 'always',
  upstream: {
    host: '127.0.0.1',
    scheme: 'http',
    port: 4180,
    prefix: '',
    locations: false,
  },
} as const satisfies VisageService;

const BaseServiceOTelCollector = {
  image: DockerImages.otelcol.image,
  environment: {
    OTEL_EXPORTER_OTLP_ENDPOINT: 'host.docker.internal:4317',
  },
  extra_hosts: ['host.docker.internal:host-gateway'],
  restart: 'always',
  mounts: {
    '/etc/otelcol-contrib': {
      bind: fileURLToPath(new URL('../otelcol', import.meta.url)),
      read_only: true,
    },
  },
  upstream: {
    port: 4318,
    prefix: '/t',
  },
} as const satisfies VisageService;

const BaseServiceViteLoopback = {
  image: DockerImages.socat.image,
  extra_hosts: ['host.docker.internal:host-gateway'],
  network_mode: 'host',
  profiles: ['linux'],
  restart: 'always',
  upstream: false,
} as const satisfies VisageService;

const DefaultProxyPolicy = {
  auth: { enabled: true, exchange: false, forward: false },
  csrf: true,
  ws: false,
  headers: {
    // Mitigate header injection by clearing auth headers.
    Authorization: '""',
    Cookie: '""',
    'X-Auth-Request-User': '""',
    'X-Auth-Request-Email': '""',
    'X-Auth-Request-Groups': '""',
    'X-Auth-Request-Preferred-Username': '""',

    // Add common proxy headers.
    'X-Real-IP': '$remote_addr',
    'X-Forwarded-For': '$proxy_add_x_forwarded_for',
    'X-Forwarded-Host': '$request_authority',
    'X-Forwarded-Port': '$server_port',
    'X-Forwarded-Proto': '$scheme',
  },
  directives: {
    proxy_connect_timeout: ['5s'],
    proxy_read_timeout: ['5s'],
    proxy_send_timeout: ['5s'],
  },
} as const satisfies ResolvedProxyPolicy;

export function resolveOptions(options: VisageOptions): ResolvedVisageOptions {
  const host = options.host?.toLowerCase() ?? 'localhost';
  const { port = 9001 } = options;
  const telemetry = options.telemetry === true ? {} : options.telemetry;
  const fluentd = telemetry
    ? (telemetry.fluentd ?? '127.0.0.1:24224')
    : undefined;
  const dex = resolveDexOptions(options);
  const services = Object.fromEntries(
    Object.entries<VisageService>({
      ...options.services,
      ...(dex && { dex: resolveDexService(options) }),
      nginx: resolveNginxService(options, port),
      oauth2_proxy: resolveOAuth2ProxyService(options, dex),
      ...(fluentd !== undefined && {
        otelcol: resolveOTelCollectorService(options, fluentd),
      }),
      vite_loopback: {
        ...BaseServiceViteLoopback,
        ...options.services?.vite_loopback,
      },
    }).map(([name, input]) => {
      const { upstream = {}, ...service } = {
        ...input,
        ...(input.host && { host: input.host.toLowerCase() }),
      };
      if (upstream === false) return [name, service] as const;
      const resolved = resolveUpstream(
        name,
        {
          ...upstream,
          ...((service.host ?? host) !== host && {
            prefix: upstream.prefix ?? '',
          }),
          auth: {
            ...upstream.auth,
            enabled: upstream.auth?.enabled ?? (service.host ?? host) === host,
          },
          headers: {
            Host: new URL(`https://${service.host ?? host}:${port}`).host,
            ...upstream.headers,
          },
        },
        'id',
      );
      if (
        !service.client &&
        Object.values(resolved.locations).some(
          ({ auth }) => auth.enabled && auth.exchange && auth.forward,
        )
      ) {
        service.client = {
          id:
            (service.host ?? host) === host
              ? new URL(
                  `${resolved.scheme}://${resolved.host}:${resolved.port}`,
                ).origin
              : undefined,
          public: true,
          redirectUri: undefined,
          postLogoutRedirectUri: undefined,
        };
      }
      return [name, { ...service, upstream: resolved }] as const;
    }),
  );
  const client = resolveAppClient(
    host,
    port,
    options.client,
    services.dex?.host,
  );
  const issuer = new URL(client.issuer);
  const remotes = Object.fromEntries(
    Object.entries<VisageUpstream>({
      ...options.remotes,
      ...(dex && {
        session: {
          host: issuer.hostname,
          port,
          auth: { forward: 'access' },
          locations: {
            '= /userinfo': {
              directives: { rewrite: '^ /userinfo break' },
            },
          },
          ...options.remotes?.session,
        },
      }),
      ...(!dex && {
        idp: {
          scheme: issuer.protocol === 'https:' ? 'https' : 'http',
          host: issuer.hostname,
          port: Number(issuer.port) || undefined,
          locations: false,
          ...options.remotes?.idp,
        },
      }),
    }).map(([name, upstream]) => [
      name,
      resolveUpstream(
        name,
        { ...upstream, scheme: upstream.scheme ?? 'https' },
        'access',
      ),
    ]),
  );

  for (const name of Object.keys(remotes)) {
    if (Object.hasOwn(services, name)) {
      throw new Error('Remote and service names must be distinct');
    }
  }

  const { secrets, clients } = resolveClients(
    host,
    port,
    client,
    services,
    remotes,
  );

  return {
    dir: resolve(options.dir ?? process.cwd()),
    host,
    port,
    client,
    secrets: {
      VISAGE_EDGE_KEY: randomBytes(32).toString('base64url'),
      OAUTH2_PROXY_COOKIE_SECRET: randomBytes(32).toString('base64url'),
      ...secrets,
    },
    telemetry: fluentd === undefined ? false : { fluentd },
    scopes: options.scopes ?? ['openid', 'offline_access'],
    cookie: resolveCookiePolicy(options),
    services: Object.fromEntries(
      Object.entries(services).map(([name, { client: _, ...service }]) => {
        const client = clients[name];
        if (!client) return [name, service] as const;
        return [
          name,
          {
            ...service,
            client,
            ...(!client.public && {
              secrets: [clientSecretName(client), ...(service.secrets ?? [])],
            }),
          },
        ] as const;
      }),
    ),
    remotes: Object.fromEntries(
      Object.entries(remotes).map(([name, upstream]) => [
        name,
        clients[name] ? { ...upstream, client: clients[name] } : upstream,
      ]),
    ),
    ...(dex && { dex }),
  };
}

function resolveDexOptions(
  options: VisageOptions,
): ResolvedVisageOptions['dex'] {
  if (options.client?.issuer !== undefined) return undefined;
  return {
    ...options.dex,
    expiry: {
      idTokens: '1m',
      ...options.dex?.expiry,
      refreshTokens: {
        reuseInterval: '1s',
        validIfNotUsedFor: '720h',
        absoluteLifetime: '720h',
        ...options.dex?.expiry?.refreshTokens,
      },
    },
    sessions: {
      absoluteLifetime: '720h',
      validIfNotUsedFor: '720h',
      ssoSharedWithDefault: 'all',
      ...options.dex?.sessions,
    },
    users: options.dex?.users ?? [
      { email: 'user@example.com', password: 'visage-password' },
    ],
  };
}

function resolveDexService(options: VisageOptions) {
  const dex = options.services?.dex ?? {};
  return {
    ...BaseServiceDex,
    ...dex,
    mounts: { ...BaseServiceDex.mounts, ...dex.mounts },
    upstream: dex.upstream !== false && {
      ...BaseServiceDex.upstream,
      ...dex.upstream,
    },
    environment: { ...BaseServiceDex.environment, ...dex.environment },
  } satisfies VisageService;
}

function resolveNginxService(options: VisageOptions, port: number) {
  const nginx = options.services?.nginx ?? {};
  return {
    ...BaseServiceNginx,
    ...nginx,
    ...(options.telemetry && {
      depends_on: ['otelcol', ...(nginx.depends_on ?? [])],
    }),
    ports: [`127.0.0.1:${port}:${port}`],
    environment: {
      ...BaseServiceNginx.environment,
      ...nginx.environment,
    },
    mounts: { ...BaseServiceNginx.mounts, ...nginx.mounts },
    secrets: [...BaseServiceNginx.secrets, ...(nginx.secrets ?? [])],
    extra_hosts: [
      ...BaseServiceNginx.extra_hosts,
      ...(nginx.extra_hosts ?? []),
    ],
  } satisfies VisageService;
}

function resolveOAuth2ProxyService(
  options: VisageOptions,
  dex: ResolvedVisageOptions['dex'],
) {
  const oauth2Proxy = options.services?.oauth2_proxy ?? {};
  return {
    ...BaseServiceOAuth2Proxy,
    ...oauth2Proxy,
    ...(dex && {
      depends_on: ['dex', ...(oauth2Proxy.depends_on ?? [])],
    }),
    mounts: { ...BaseServiceOAuth2Proxy.mounts, ...oauth2Proxy.mounts },
    secrets: [
      ...BaseServiceOAuth2Proxy.secrets,
      ...(oauth2Proxy.secrets ?? []),
    ],
    upstream: oauth2Proxy.upstream !== false && {
      ...BaseServiceOAuth2Proxy.upstream,
      ...oauth2Proxy.upstream,
    },
  } satisfies VisageService;
}

function resolveOTelCollectorService(options: VisageOptions, fluentd: string) {
  const otelcol = options.services?.otelcol ?? {};
  const upstream = otelcol.upstream || {};
  const prefix = (
    upstream.prefix ?? BaseServiceOTelCollector.upstream.prefix
  ).replace(/(?<!\/)\/+$/, '');
  const pattern = prefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return {
    ...BaseServiceOTelCollector,
    ports: [`${fluentd}:24224`],
    ...otelcol,
    upstream: otelcol.upstream !== false && {
      ...BaseServiceOTelCollector.upstream,
      ...upstream,
      prefix,
      directives: {
        ...(prefix && { rewrite: `^${pattern}(?:/(.*))?$ /$1 break` }),
        ...upstream.directives,
      },
    },
    environment: {
      ...BaseServiceOTelCollector.environment,
      ...otelcol.environment,
    },
  } satisfies VisageService;
}

export function clientSecretName({ issuer, name }: ResolvedClient): string {
  const hostname = new URL(issuer).hostname.replaceAll('.', '_').toUpperCase();
  return `VISAGE_${hostname}_${name.toUpperCase()}_CLIENT_SECRET`;
}

function resolveAppClient(
  host: string,
  port: number,
  {
    redirectUri,
    postLogoutRedirectUri,
    ...client
  }: VisageOIDCClient | undefined = {},
  dexHost?: string,
): ResolvedClient {
  const origin = new URL(`https://${host}:${port}`).origin;
  const issuer =
    client?.issuer ??
    new URL(`https://${dexHost ?? BaseServiceDex.host}:${port}`).origin;
  const id = client.id ?? origin;
  return {
    end_session_endpoint: issuer.replace(/(?<!\/)\/+$/, '') + '/logout',
    ...client,
    public: client.public ?? false,
    issuer,
    id,
    name: /^[a-zA-Z0-9_.-]+$/.test(id) ? id : 'app',
    redirectUris: [redirectUri ?? `${origin}/session/callback`],
    postLogoutRedirectUris: postLogoutRedirectUri
      ? [postLogoutRedirectUri]
      : [origin],
  };
}

function resolveClients(
  host: string,
  port: number,
  app: ResolvedClient,
  services: { readonly [name: string]: VisageService },
  remotes: { readonly [name: string]: ResolvedUpstream },
): {
  readonly secrets: ResolvedVisageOptions['secrets'];
  readonly clients: Record<string, ResolvedClient>;
} {
  const registrations: Record<
    string,
    Record<string, ResolvedClient>
  > = Object.create(null);
  registrations[app.issuer] = Object.create(null);
  registrations[app.issuer][app.id] = app;
  const clients: Record<string, ResolvedClient> = Object.create(null);
  for (const [name, service] of Object.entries(services)) {
    if (!service.client) continue;
    const hostname = service.host ?? host;
    const origin = new URL(`https://${hostname}:${port}`).origin;
    const issuer = service.client.issuer ?? app.issuer;
    const id =
      service.client.id ??
      (hostname === host && issuer === app.issuer ? app.id : origin);
    const { redirectUri, postLogoutRedirectUri, ...client } = {
      redirectUri: `${origin}/session/callback`,
      postLogoutRedirectUri: origin,
      ...service.client,
      public:
        service.client.public ??
        (issuer === app.issuer && id === app.id && app.public),
    };
    const shared =
      (clients[name] ??=
      (registrations[issuer] ??= Object.create(null))[id] ??=
        {
          ...client,
          issuer,
          id,
          name: /^[a-zA-Z0-9_.-]+$/.test(id) ? id : name,
          redirectUris: [],
          postLogoutRedirectUris: [],
        });
    if (client.public !== shared.public) {
      throw new Error('Shared OAuth clients must agree on public status');
    }
    if (redirectUri && !shared.redirectUris.includes(redirectUri)) {
      shared.redirectUris.push(redirectUri);
    }
    if (
      postLogoutRedirectUri &&
      !shared.postLogoutRedirectUris.includes(postLogoutRedirectUri)
    ) {
      shared.postLogoutRedirectUris.push(postLogoutRedirectUri);
    }
  }
  for (const [name, remote] of Object.entries(remotes)) {
    const { scheme, host, port, locations } = remote;
    const exchange = Object.values(locations).some(
      ({ auth }) => auth.enabled && auth.exchange && auth.forward,
    );
    if (!exchange) continue;
    const id = new URL(`${scheme}://${host}:${port}`).origin;
    clients[name] = registrations[app.issuer][id] ??= {
      id,
      name,
      issuer: app.issuer,
      public: true,
      redirectUris: [],
      postLogoutRedirectUris: [],
    };
  }
  const secrets: Record<string, string> = {};
  for (const client of Object.values(registrations).flatMap(Object.values)) {
    if (client.public) continue;
    const name = clientSecretName(client);
    if (Object.hasOwn(secrets, name)) {
      throw new Error('OAuth client secret names must be unique');
    }
    secrets[name] = client.secret ?? randomBytes(32).toString('base64url');
  }
  return { secrets, clients };
}

function resolveCookiePolicy({ cookie = {} }: VisageOptions) {
  const cookieName = cookie.name ?? 'sess';
  const cookiePath = cookie.path ?? '/';
  return {
    cookie_expire: '720h',
    cookie_refresh: '30s',
    cookie_path: cookiePath,
    cookie_name:
      !cookie.domains?.length && cookiePath === '/'
        ? cookieName.startsWith('__Host-')
          ? cookieName
          : `__Host-${cookieName}`
        : cookieName,
    ...(cookie.expire === undefined ? {} : { cookie_expire: cookie.expire }),
    ...(cookie.refresh === undefined ? {} : { cookie_refresh: cookie.refresh }),
    ...(cookie.domains === undefined ? {} : { cookie_domains: cookie.domains }),
  } satisfies ResolvedCookiePolicy;
}

type ConfigOptions = ResolvedVisageOptions & {
  readonly appPort: number;
  readonly ssr?: boolean;
};

export function resolveConfig(options: ConfigOptions): VisageConfig {
  const cache = join(options.dir, '.visage');
  const packageName = resolvePackage(options.dir);
  const services = resolveServicesConfig(options, packageName);
  const hosts = new Set([options.host]);
  for (const { host } of Object.values(services)) {
    if (host !== undefined) hosts.add(host);
  }
  for (const name of Object.keys(services)) {
    if (hosts.has(name.toLowerCase())) {
      throw new Error('Public hostnames and service names must be distinct');
    }
  }
  const dex = resolveDexConfig(options, services.dex?.upstream);
  const dexOrigin = dex && new URL(`http://${dex.web.http}`).origin;
  const app = {
    host: options.host,
    port: options.port,
    client: {
      ...options.client,
      ...(dex && {
        authorization: options.client.authorization ?? dex.issuer + '/auth',
        token: options.client.token ?? `${dexOrigin}/token`,
        jwks: options.client.jwks ?? `${dexOrigin}/keys`,
      }),
    },
    cookie: options.cookie,
    scopes: options.scopes,
    upstream: resolveUpstream(
      'app',
      {
        ...BaseAppUpstream,
        ...(options.ssr && SsrAppUpstream),
        port: options.appPort,
        headers: {
          ...BaseAppUpstream.headers,
          Host: new URL(`https://${options.host}:${options.port}`).host,
          ...(options.scopes.includes('email')
            ? { 'X-Auth-Request-Email': '$visage_email' }
            : {}),
        },
      },
      'id',
    ),
  };
  return {
    hosts: [...hosts],
    package: packageName,
    telemetry: Boolean(options.telemetry),
    secrets: options.secrets,
    cache,
    files: {
      compose: './compose.yaml',
      dex: './dex.yaml',
      oauth2Proxy: './oauth2-proxy.toml',
      nginx: './nginx',
    },
    app,
    dex,
    services,
    remotes: options.remotes,
  };
}

function resolveDexConfig(
  options: ResolvedVisageOptions,
  upstream?: ResolvedUpstream,
): ResolvedDexConfig | undefined {
  const { dex } = options;
  if (dex === undefined) return undefined;
  const { host, port } = upstream ?? BaseServiceDex.upstream;
  return {
    issuer: options.client.issuer,
    storage: { type: 'memory' },
    web: {
      http: `${host}:${port}`,
    },
    oauth2: { skipApprovalScreen: true },
    staticClients: Object.values(
      Object.fromEntries([
        [options.client.id, options.client],
        ...Object.values({ ...options.services, ...options.remotes }).flatMap(
          ({ client }) =>
            client?.issuer === options.client.issuer
              ? [[client.id, client] as const]
              : [],
        ),
      ]),
    ).map((client) => ({
      id: client.id,
      name: client.name,
      ...(client.public
        ? { public: true }
        : {
            secret: `{{ file.Read "/run/secrets/${clientSecretName(client)}" }}`,
          }),
      ...(client.id !== options.client.id && {
        trustedPeers: [options.client.id],
      }),
      ...(client.redirectUris.length > 0 && {
        refreshTokenLifetime: 'session',
        redirectURIs: client.redirectUris,
      }),
      ...(client.postLogoutRedirectUris.length > 0 && {
        postLogoutRedirectURIs: client.postLogoutRedirectUris,
      }),
    })),
    enablePasswordDB: true,
    expiry: dex.expiry,
    sessions: dex.sessions,
    users: dex.users.map((user) => ({
      email: user.email,
      password: user.password,
      username: user.username ?? user.email.split('@', 1)[0],
      userID: user.userID ?? user.email,
    })),
  };
}

function resolvePackage(root: string): string {
  try {
    return JSON.parse(
      readFileSync(join(root, 'package.json'), 'utf8'),
    ).name.trim();
  } catch {
    return basename(resolve(root));
  }
}

function resolveServicesConfig(
  options: ConfigOptions,
  packageName: string,
): { readonly [name: string]: ResolvedService } {
  const { appPort, client: app, services, telemetry } = options;
  return Object.fromEntries(
    Object.entries({
      ...services,
      ...(options.dex && {
        dex: {
          ...services.dex,
          secrets: [
            ...new Set([
              ...(app.public ? [] : [clientSecretName(app)]),
              ...Object.values(services).flatMap(({ client }) =>
                client && !client.public && client.issuer === app.issuer
                  ? [clientSecretName(client)]
                  : [],
              ),
              ...(services.dex.secrets ?? []),
            ]),
          ],
        },
      }),
      nginx: {
        ...services.nginx,
        ...(options.ssr && {
          mounts: {
            ...services.nginx.mounts,
            '/etc/nginx/bundles': {
              bind: '.visage/bundles/ssr',
              read_only: true,
            },
          },
        }),
        environment: {
          OTEL_SERVICE_NAMESPACE: packageName,
          ...services.nginx.environment,
        },
      },
      vite_loopback: {
        command:
          `tcp-listen:${appPort},fork,bind=host.docker.internal ` +
          `tcp-connect:127.0.0.1:${appPort}`,
        ...services.vite_loopback,
      },
    }).map(([name, { networks, mounts, ...service }]) => {
      return [
        name,
        {
          read_only: !service.secrets?.length,
          ...(telemetry && telemetry.fluentd !== undefined
            ? {
                logging: {
                  driver: 'fluentd',
                  options: {
                    'fluentd-address': telemetry.fluentd,
                    'fluentd-async': 'true',
                    'cache-disabled': 'true',
                    tag: `${packageName}/${name}|{{.ImageName}}`,
                  },
                },
              }
            : {}),
          ...service,
          ...(service.build !== undefined && {
            build: resolve(options.dir, service.build),
          }),
          volumes: Object.entries<VisageMount>({
            '/etc/ssl/certs/visage.pem': {
              bind: '.visage/nginx/certs/ca.crt',
              read_only: true,
            },
            ...mounts,
          }).map(([target, { read_only, ...mount }]) => ({
            target,
            read_only,
            ...('bind' in mount
              ? {
                  type: 'bind' as const,
                  source: resolve(options.dir, mount.bind),
                }
              : 'volume' in mount
                ? { type: 'volume' as const, source: mount.volume }
                : { type: 'tmpfs' as const, tmpfs: mount }),
          })),
          ...(service.network_mode === undefined
            ? { networks: [...new Set([name, ...(networks ?? [])])] }
            : {}),
        } satisfies ResolvedService,
      ];
    }),
  );
}

function resolveUpstream(
  name: string,
  upstream: VisageUpstream,
  defaultForward: 'id' | 'access',
): ResolvedUpstream {
  const { locations = { '/': true } } = upstream;
  const prefix = upstream.prefix?.replace(/(?<!\/)\/+$/, '') ?? `/${name}`;
  const scheme = upstream.scheme ?? 'http';
  const host = upstream.host ?? name;
  const port = upstream.port ?? (scheme === 'https' ? 443 : 80);
  const headers = {
    ...upstream.headers,
    Host: upstream.headers?.Host ?? new URL(`${scheme}://${host}:${port}`).host,
  };
  return {
    ...upstream,
    scheme,
    host,
    port,
    locations: Object.fromEntries(
      Object.entries<VisageProxyPolicy | boolean>(
        locations === false ? {} : locations,
      ).flatMap(([location, override]) => {
        if (override === false) return [];
        const policy = override === true ? {} : override;
        const {
          enabled = true,
          exchange = false,
          forward = Boolean(exchange),
        } = {
          ...upstream.auth,
          ...policy.auth,
        };
        const resolved = resolveUpstreamLocation({
          ...policy,
          ws: policy.ws ?? upstream.ws,
          csrf: policy.csrf ?? upstream.csrf,
          auth: {
            enabled,
            exchange: exchange === true ? 'id' : exchange,
            forward:
              forward === true
                ? exchange
                  ? 'access'
                  : defaultForward
                : forward,
          },
          headers: { ...headers, ...policy.headers },
          directives: { ...upstream.directives, ...policy.directives },
        });
        const path = location.startsWith('=')
          ? `= ${prefix}${location.slice(1).trimStart()}`
          : prefix + location;
        const route = [path, resolved] as const;
        return prefix && location === '/'
          ? [route, [`= ${prefix}`, resolved] as const]
          : [route];
      }),
    ),
  };
}

function resolveUpstreamLocation(
  location: VisageProxyPolicy & { readonly auth: ResolvedProxyPolicy['auth'] },
): ResolvedProxyPolicy {
  const { auth, ws = false } = location;
  return {
    ...DefaultProxyPolicy,
    ...location,
    ws,
    csrf: location.csrf ?? auth.enabled,
    headers: {
      ...DefaultProxyPolicy.headers,
      ...(auth.enabled && auth.forward
        ? { Authorization: '$visage_authorization' }
        : {}),
      ...(ws
        ? {
            Connection: '$connection_upgrade',
            Upgrade: '$http_upgrade',
          }
        : {}),
      ...(location.headers ?? {}),
    } satisfies ResolvedProxyPolicy['headers'],
    directives: {
      ...DefaultProxyPolicy.directives,
      ...(ws
        ? {
            proxy_http_version: ['1.1'],
            proxy_read_timeout: ['1h'],
          }
        : {}),
      ...Object.fromEntries(
        Object.entries(location.directives ?? {}).map(([name, value]) => [
          name,
          Array.isArray(value) ? value : [value],
        ]),
      ),
    } satisfies ResolvedProxyPolicy['directives'],
  } satisfies ResolvedProxyPolicy;
}
