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
  VisageOAuthClient,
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
    readonly refreshTokenLifetime: 'session';
    readonly postLogoutRedirectURIs: readonly string[];
    readonly redirectURIs: readonly string[];
  }[];
  readonly enablePasswordDB: true;
  readonly expiry: VisageDexExpiry;
  readonly sessions: VisageDexSessions;
  readonly users: readonly Required<VisageDexUser>[];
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
  readonly dex?: VisageDexOptions & {
    readonly issuer: string;
    readonly staticClients: readonly ResolvedClient[];
  };
  readonly secrets: { readonly [name: string]: string };
  readonly services: {
    readonly [name: string]: VisageService & {
      readonly client?: ResolvedClient;
    };
  };
  readonly remotes: { readonly [name: string]: VisageUpstream };
};

type ResolvedProxyPolicy = {
  readonly ws: boolean;
  readonly auth: {
    readonly enabled: boolean;
    readonly forward: false | 'id' | 'access';
  };
  readonly csrf: boolean;
  readonly headers: { readonly [name: string]: string };
  readonly directives: { readonly [name: string]: readonly string[] };
};

type ResolvedUpstream = {
  readonly scheme: 'http' | 'https';
  readonly host: string;
  readonly port: number;
  readonly locations: { readonly [path: string]: ResolvedProxyPolicy };
  readonly http?: string;
};

type ResolvedService = Omit<VisageService, 'mounts'> & {
  readonly volumes?: readonly {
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
    Host: '$host',
    [VisageEdgeKeyHeader]: '$edge_key',
    'X-Auth-Request-User': '$visage_user',
  },
  auth: { enabled: true, forward: false },
  csrf: true,
  ws: true,
} as const satisfies VisageUpstream;

const BaseServiceDex = {
  host: 'idp.localhost',
  image: DockerImages.dex.image,
  read_only: false,
  command: ['dex', 'serve', '/etc/dex/dex.yaml'],
  mounts: { '/etc/dex/dex.yaml': { bind: './dex.yaml', read_only: true } },
  environment: { DEX_SESSIONS_ENABLED: 'true' },
  network_mode: 'service:nginx',
  restart: 'always',
  upstream: {
    host: '127.0.0.1',
    scheme: 'http',
    port: 5556,
    prefix: '',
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
  secrets: ['VISAGE_EDGE_KEY'],
  image: DockerImages.nginx.image,
  restart: 'always',
  upstream: false,
  user: `${process.getuid?.() ?? 101}:${process.getgid?.() ?? 101}`,
  environment: {
    OTEL_EXPORTER_OTLP_ENDPOINT: 'http://otelcol:4317',
    OTEL_SERVICE_NAME: 'nginx',
  },
  mounts: {
    '/etc/nginx/certs': { bind: './nginx/certs', read_only: true },
    '/etc/nginx/nginx.conf': { bind: './nginx/nginx.conf', read_only: true },
    '/etc/nginx/http.d': { mode: 0o1777 },
    '/var/cache/nginx': { mode: 0o1777 },
  },
} as const satisfies VisageService;

const BaseServiceOAuth2Proxy = {
  secrets: ['OAUTH2_PROXY_COOKIE_SECRET'],
  image: DockerImages.oauth2_proxy.image,
  command: ['--config', '/etc/oauth2-proxy/config.toml'],
  mounts: {
    '/etc/oauth2-proxy/config.toml': {
      bind: './oauth2-proxy.toml',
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

const DefaultProxyPolicy = {
  auth: { enabled: true, forward: false },
  csrf: true,
  ws: false,
  headers: {
    Host: '$host',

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
    'X-Forwarded-Proto': '$scheme',
  },
  directives: {
    proxy_connect_timeout: ['5s'],
    proxy_read_timeout: ['5s'],
    proxy_send_timeout: ['5s'],
  },
} as const satisfies ResolvedProxyPolicy;

export function resolveOptions(options: VisageOptions): ResolvedVisageOptions {
  const { host = 'localhost', port = 9001 } = options;
  const telemetry = options.telemetry === true ? {} : options.telemetry;
  const { secrets, remotes, ...rest } = resolveClients(host, port, options);
  return {
    dir: resolve(options.dir ?? process.cwd()),
    host,
    port,
    secrets: {
      VISAGE_EDGE_KEY: randomBytes(32).toString('base64url'),
      OAUTH2_PROXY_COOKIE_SECRET: randomBytes(32).toString('base64url'),
      ...secrets,
    },
    telemetry: telemetry
      ? { fluentd: telemetry.fluentd ?? '127.0.0.1:24224' }
      : false,
    scopes: options.scopes ?? ['openid', 'offline_access'],
    cookie: resolveCookiePolicy(options),
    remotes: { ...options.remotes, ...remotes },
    ...rest,
  };
}

export function clientSecretName({ issuer, name }: ResolvedClient): string {
  const hostname = new URL(issuer).hostname.replaceAll('.', '_').toUpperCase();
  return `VISAGE_${hostname}_${name.toUpperCase()}_CLIENT_SECRET`;
}

function resolveClient(
  issuer: string,
  name: string,
  origin: string,
  { redirectUri, ...options }: VisageOIDCClient | VisageOAuthClient = {},
): ResolvedClient {
  const id = options.id ?? origin;
  return {
    public: false,
    ...options,
    issuer: options.issuer ?? issuer,
    id,
    name: /^[a-zA-Z0-9_.-]+$/.test(id) ? id : name,
    redirectUris: [redirectUri ?? `${origin}/session/callback`],
    postLogoutRedirectUris:
      'postLogoutRedirectUri' in options && options.postLogoutRedirectUri
        ? [options.postLogoutRedirectUri]
        : [origin],
  };
}

function resolveClients(
  host: string,
  port: number,
  options: VisageOptions,
): {
  readonly client: ResolvedVisageOptions['client'];
  readonly dex?: ResolvedVisageOptions['dex'];
  readonly remotes?: ResolvedVisageOptions['remotes'];
  readonly secrets: ResolvedVisageOptions['secrets'];
  readonly services: ResolvedVisageOptions['services'];
} {
  const origin = `https://${host}:${port}`;
  const issuer =
    options.client?.issuer ??
    `https://${options.services?.dex?.host ?? BaseServiceDex.host}:${port}`;
  const app = resolveClient(issuer, 'app', origin, {
    end_session_endpoint: issuer.replace(/(?<!\/)\/+$/, '') + '/logout',
    ...options.client,
  });
  const {
    protocol: issuerProtocol,
    hostname: issuerHostname,
    port: issuerPort,
  } = new URL(app.issuer);
  const clients: Record<string, Record<string, ResolvedClient>> = {
    [issuer]: Object.create(null),
  };
  clients[issuer][app.id] = app;
  for (const [name, service] of Object.entries(options.services ?? {})) {
    if (!service.client) continue;
    const origin = `https://${service.host ?? host}:${port}`;
    const client = resolveClient(
      service.client.issuer ?? app.issuer,
      name,
      origin,
      service.client,
    );
    clients[client.issuer] ??= Object.create(null);
    const { redirectUris, postLogoutRedirectUris } = (clients[client.issuer][
      client.id
    ] ??= client);
    Object.assign(redirectUris, [
      ...new Set([...redirectUris, ...client.redirectUris]),
    ]);
    Object.assign(postLogoutRedirectUris, [
      ...new Set([...postLogoutRedirectUris, ...client.postLogoutRedirectUris]),
    ]);
  }
  const secrets: Record<string, string> = {};
  for (const client of Object.values(clients).flatMap(Object.values)) {
    if (client.public) continue;
    const name = clientSecretName(client);
    if (Object.hasOwn(secrets, name)) {
      throw new Error('OAuth client secret names must be unique');
    }
    secrets[name] = client.secret ?? randomBytes(32).toString('base64url');
  }
  return {
    secrets,
    client: app,
    services: Object.fromEntries(
      Object.entries(options.services ?? {}).map(
        ([name, { client, ...service }]) => {
          if (!client) return [name, service] as const;
          const issuer = client.issuer ?? app.issuer;
          const origin = `https://${service.host ?? host}:${port}`;
          const id = client.id ?? origin;
          const shared = clients[issuer][id];
          return [
            name,
            {
              ...service,
              client: shared,
              ...(!shared.public && {
                secrets: [clientSecretName(shared), ...(service.secrets ?? [])],
              }),
            },
          ] as const;
        },
      ),
    ),
    ...(options.client?.issuer === undefined
      ? {
          dex: {
            issuer: app.issuer,
            staticClients: Object.values(clients[app.issuer]),
            ...options.dex,
          } satisfies ResolvedVisageOptions['dex'],
        }
      : {
          remotes: {
            idp: {
              scheme: issuerProtocol === 'https:' ? 'https' : 'http',
              host: issuerHostname,
              port: Number(issuerPort) || undefined,
              locations: false,
              ...options.remotes?.idp,
            } satisfies VisageUpstream,
          },
        }),
  };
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

export function resolveConfig(
  options: ResolvedVisageOptions & { readonly appPort: number },
): VisageConfig {
  const cache = join(options.dir, '.visage');
  const packageName = resolvePackage(options.dir);
  const services = resolveServicesConfig(packageName, cache, options);
  for (const name of Object.keys(options.remotes)) {
    if (Object.hasOwn(services, name)) {
      throw new Error('Remote and service names must be distinct');
    }
  }
  const dex = resolveDexConfig(options, services.dex?.upstream);
  const app = {
    host: options.host,
    port: options.port,
    client: {
      ...options.client,
      ...(dex && {
        authorization: options.client.authorization ?? dex.issuer + '/auth',
        token: options.client.token ?? `http://${dex.web.http}/token`,
        jwks: options.client.jwks ?? `http://${dex.web.http}/keys`,
      }),
    },
    cookie: options.cookie,
    scopes: options.scopes,
    upstream: resolveUpstreamConfig(
      'app',
      {
        ...BaseAppUpstream,
        port: options.appPort,
        headers: {
          ...BaseAppUpstream.headers,
          ...(options.scopes.includes('email')
            ? { 'X-Auth-Request-Email': '$visage_email' }
            : {}),
        },
      },
      'id',
    ),
  };
  return {
    hosts: [
      ...new Set([
        options.host,
        ...Object.values(services)
          .map((service) => service.host)
          .filter((host) => host !== undefined),
      ]),
    ],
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
    remotes: Object.fromEntries(
      Object.entries(options.remotes).map(([name, upstream]) => [
        name,
        resolveUpstreamConfig(
          name,
          {
            ...upstream,
            scheme: upstream.scheme ?? 'https',
            headers: { Host: upstream.host ?? name, ...upstream.headers },
          },
          'access',
        ),
      ]),
    ),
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
    issuer: dex.issuer,
    storage: { type: 'memory' },
    web: {
      http: `${host}:${port}`,
    },
    oauth2: { skipApprovalScreen: true },
    staticClients: dex.staticClients.map((client) => ({
      id: client.id,
      name: client.name,
      ...(client.public
        ? { public: true }
        : {
            secret: `{{ file.Read "/run/secrets/${clientSecretName(client)}" }}`,
          }),
      refreshTokenLifetime: 'session',
      redirectURIs: client.redirectUris,
      postLogoutRedirectURIs: client.postLogoutRedirectUris,
    })),
    enablePasswordDB: true,
    expiry: {
      idTokens: '1m',
      ...dex.expiry,
      refreshTokens: {
        reuseInterval: '1s',
        validIfNotUsedFor: '720h',
        absoluteLifetime: '720h',
        ...dex.expiry?.refreshTokens,
      },
    },
    sessions: {
      absoluteLifetime: '720h',
      validIfNotUsedFor: '720h',
      ssoSharedWithDefault: 'all',
      ...dex.sessions,
    },
    users: (
      dex.users ?? [{ email: 'user@example.com', password: 'visage-password' }]
    ).map((user) => ({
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
  packageName: string,
  cache: string,
  options: ResolvedVisageOptions & { readonly appPort: number },
): { readonly [name: string]: ResolvedService } {
  const {
    services: { dex = {}, nginx = {}, oauth2_proxy = {} },
    telemetry,
  } = options;
  const services: ResolvedVisageOptions['services'] = {
    ...options.services,
    ...(options.dex !== undefined
      ? {
          dex: {
            ...BaseServiceDex,
            ...dex,
            mounts: { ...BaseServiceDex.mounts, ...dex.mounts },
            secrets: [
              ...options.dex.staticClients.flatMap((client) =>
                client.public ? [] : [clientSecretName(client)],
              ),
              ...(dex.secrets ?? []),
            ],
            upstream:
              dex.upstream === false
                ? false
                : {
                    ...BaseServiceDex.upstream,
                    http: `
                      map "$request_method:$uri" $dex_password_limit_key {
                          default "";
                          ~^POST:/auth/[^/]+/login$ $binary_remote_addr;
                      }
                      limit_req_zone $dex_password_limit_key zone=dex_password:1m rate=1r/s;`,
                    ...(typeof dex.upstream === 'object' ? dex.upstream : {}),
                  },
            environment: { ...BaseServiceDex.environment, ...dex.environment },
          },
        }
      : {}),
    nginx: {
      ...BaseServiceNginx,
      ...nginx,
      ...(telemetry && {
        depends_on: ['otelcol', ...(nginx.depends_on ?? [])],
      }),
      ports: [`127.0.0.1:${options.port}:${options.port}`],
      environment: {
        ...BaseServiceNginx.environment,
        OTEL_SERVICE_NAMESPACE: packageName,
        ...nginx.environment,
      },
      mounts: { ...BaseServiceNginx.mounts, ...nginx.mounts },
      secrets: [...BaseServiceNginx.secrets, ...(nginx.secrets ?? [])],
      extra_hosts: [
        'host.docker.internal:host-gateway',
        ...(nginx.extra_hosts ?? []),
      ],
    },
    oauth2_proxy: {
      ...BaseServiceOAuth2Proxy,
      ...oauth2_proxy,
      ...(options.dex
        ? { depends_on: ['dex', ...(oauth2_proxy.depends_on ?? [])] }
        : {}),
      mounts: { ...BaseServiceOAuth2Proxy.mounts, ...oauth2_proxy.mounts },
      secrets: [
        ...BaseServiceOAuth2Proxy.secrets,
        ...(options.client.public ? [] : [clientSecretName(options.client)]),
        ...(oauth2_proxy.secrets ?? []),
      ],
      upstream: {
        ...BaseServiceOAuth2Proxy.upstream,
        ...(typeof oauth2_proxy.upstream === 'object'
          ? oauth2_proxy.upstream
          : {}),
      },
    },
    ...(telemetry ? { otelcol: resolveOTelCollectorService(options) } : {}),
    vite_loopback: {
      image: DockerImages.socat.image,
      command:
        `tcp-listen:${options.appPort},fork,bind=host.docker.internal ` +
        `tcp-connect:127.0.0.1:${options.appPort}`,
      extra_hosts: ['host.docker.internal:host-gateway'],
      network_mode: 'host',
      profiles: ['linux'],
      restart: 'always',
      upstream: false,
      ...options.services.vite_loopback,
    },
  };
  return Object.fromEntries(
    Object.entries(services).map(
      ([name, { upstream: override, networks, mounts, ...service }]) => {
        const upstream = typeof override === 'object' ? override : {};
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
            ...(mounts === undefined && service.host === undefined
              ? {}
              : {
                  volumes: Object.entries<VisageMount>({
                    ...(service.host === undefined
                      ? {}
                      : {
                          '/etc/ssl/certs/visage.pem': {
                            bind: resolve(cache, './nginx/certs/ca.crt'),
                            read_only: true,
                          },
                        }),
                    ...mounts,
                  }).map(([target, { read_only, ...mount }]) => ({
                    target,
                    read_only,
                    ...('bind' in mount
                      ? {
                          type: 'bind' as const,
                          source: resolve(
                            options.services[name]?.mounts?.[target]
                              ? options.dir
                              : cache,
                            mount.bind,
                          ),
                        }
                      : 'volume' in mount
                        ? { type: 'volume' as const, source: mount.volume }
                        : { type: 'tmpfs' as const, tmpfs: mount }),
                  })),
                }),
            ...(service.network_mode === undefined
              ? { networks: [...new Set([name, ...(networks ?? [])])] }
              : {}),
            ...(override === false
              ? {}
              : {
                  upstream: resolveUpstreamConfig(
                    name,
                    {
                      ...upstream,
                      auth: {
                        ...upstream.auth,
                        enabled:
                          upstream.auth?.enabled ?? service.host === undefined,
                      },
                      prefix:
                        upstream.prefix ??
                        (service.host === undefined ? undefined : ''),
                    },
                    'id',
                  ),
                }),
          } satisfies ResolvedService,
        ];
      },
    ),
  );
}

function resolveOTelCollectorService(options: ResolvedVisageOptions) {
  const otelcol = options.services.otelcol ?? {};
  const upstream = typeof otelcol.upstream === 'object' ? otelcol.upstream : {};
  const prefix = (
    upstream.prefix ?? BaseServiceOTelCollector.upstream.prefix
  ).replace(/\/+$/, '');
  const pattern = prefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const fluentd = options.telemetry ? options.telemetry.fluentd : undefined;
  return {
    ...BaseServiceOTelCollector,
    ports: fluentd === undefined ? [] : [`${fluentd}:24224`],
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
  } satisfies ResolvedVisageOptions['services'][string];
}

function resolveUpstreamConfig(
  name: string,
  upstream: VisageUpstream,
  defaultForward: 'id' | 'access',
): ResolvedUpstream {
  const { locations = { '/': true } } = upstream;
  const prefix = upstream.prefix?.replace(/\/+$/, '') ?? `/${name}`;
  const scheme = upstream.scheme ?? 'http';
  const host = upstream.host ?? name;
  return {
    ...upstream,
    scheme,
    host,
    port: upstream.port ?? (scheme === 'https' ? 443 : 80),
    locations: Object.fromEntries(
      Object.entries<VisageProxyPolicy | boolean>(
        locations === false ? {} : locations,
      ).flatMap(([location, override]) => {
        if (override === false) return [];
        const policy = override === true ? {} : override;
        const auth = { ...upstream.auth, ...policy.auth };
        const resolved = resolveUpstreamLocationConfig({
          ...policy,
          ws: policy.ws ?? upstream.ws,
          csrf: policy.csrf ?? upstream.csrf,
          auth: {
            enabled: auth.enabled ?? true,
            forward:
              auth.forward === true ? defaultForward : (auth.forward ?? false),
          },
          headers: { ...upstream.headers, ...policy.headers },
          directives: { ...upstream.directives, ...policy.directives },
        });
        const route = [prefix + location, resolved] as const;
        return prefix && location === '/'
          ? [route, [`= ${prefix}`, resolved] as const]
          : [route];
      }),
    ),
  };
}

function resolveUpstreamLocationConfig(
  location: VisageProxyPolicy & { readonly auth: ResolvedProxyPolicy['auth'] },
): ResolvedProxyPolicy {
  const { ws = false } = location;
  return {
    ...DefaultProxyPolicy,
    ...location,
    ws,
    csrf: location.csrf ?? location.auth.enabled,
    headers: {
      ...DefaultProxyPolicy.headers,
      ...(location.auth.enabled && location.auth.forward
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
