/**
 * Optional configuration for Visage as a Vite plugin or standalone node server.
 */
export type VisageOptions = {
  /**
   * Project directory for relative bind sources, local build contexts, package
   * identity, and generated files in `.visage`.
   *
   * Defaults to the Vite project root or the current working directory for a
   * standalone server.
   */
  readonly dir?: string;
  /**
   * Browser-facing hostname for the local Visage HTTPS origin.
   *
   * @defaultValue `'localhost'`
   */
  readonly host?: string;
  /**
   * Browser-facing HTTPS port for the local Visage proxy.
   *
   * @defaultValue `9001`
   */
  readonly port?: number;
  /**
   * OAuth2 Proxy session cookie settings for name, browser scope, lifetime, and
   * refresh timing.
   */
  readonly cookie?: VisageCookiePolicy;
  /**
   * Scopes requested by OAuth2 Proxy during browser sign-in.
   *
   * @defaultValue `['openid', 'offline_access']`
   */
  readonly scopes?: readonly string[];
  readonly dex?: VisageDexOptions;
  /**
   * OIDC client settings shared by Dex or an external IdP and OAuth2 Proxy.
   */
  readonly client?: VisageOIDCClient;
  /** @defaultValue `false` */
  readonly telemetry?:
    | boolean
    | {
        /**
         * Host IP and port for Docker's Fluentd logging destination and the
         * Collector's published Fluent Forward port.
         * @defaultValue `'127.0.0.1:24224'`
         */
        readonly fluentd?: string;
      };
  /**
   * Additional or replacement Docker Compose services managed with the Vite
   * dev-server lifecycle.
   */
  readonly services?: { readonly [name: string]: VisageService };
  /**
   * Remotes are proxy targets whose processes Visage does not manage. Remote
   * and service names must be distinct.
   */
  readonly remotes?: { readonly [name: string]: VisageUpstream };
};

/** Mount options, keyed by the container target in a service's mounts map. */
export type VisageMount = { readonly read_only?: boolean } & (
  | { readonly bind: string }
  | { readonly volume: string }
  | { readonly mode?: number } // tmpfs
);

/**
 * Settings for the browser session cookie managed by OAuth2 Proxy.
 *
 * OAuth2 Proxy keeps OIDC session state behind this cookie. The cookie expires
 * after its configured lifetime from login or the last successful refresh.
 */
export type VisageCookiePolicy = {
  /**
   * Browser session cookie base name. When no domains are configured and the
   * path is `/`, Visage adds a `__Host-` prefix making the effective default
   * cookie name `__Host-sess`.
   *
   * @defaultValue `'sess'`
   */
  readonly name?: string;
  /**
   * Cookie lifetime from login or the last successful refresh, not an absolute
   * deadline from the original login. Keep this aligned with the identity provider's
   * refresh-token lifetime to avoid sessions that can no longer be refreshed.
   *
   * @defaultValue `'720h'`
   */
  readonly expire?: string;
  /**
   * Session age after which OAuth2 Proxy attempts refresh using the stored
   * refresh token, when one is available. If upstreams validate forwarded
   * bearer tokens, set this below the relevant token lifetime so OAuth2 Proxy
   * refreshes before forwarding expired token material.
   *
   * @defaultValue `'30s'`
   */
  readonly refresh?: string;
  /**
   * Cookie domains for sharing one session across hostnames. Omit for a
   * host-only cookie.
   */
  readonly domains?: readonly string[];
  /**
   * Cookie path scope. Keep broad enough for every protected route that should
   * send the session. Omit for a host-only cookie.
   *
   * @defaultValue `'/'`
   */
  readonly path?: string;
};

/** Managed Dex identity provider options. */
export type VisageDexOptions = {
  /**
   * Token expiration and rotation settings rendered into the Dex config.
   *
   * @see {@link https://dexidp.io/docs/configuration/tokens/#expiration-and-rotation-settings}
   */
  readonly expiry?: VisageDexExpiry;
  /**
   * Authentication session lifetimes rendered into the Dex config.
   */
  readonly sessions?: VisageDexSessions;
  /**
   * Static username/password users rendered into the Dex config.
   *
   * @defaultValue `[{ email: 'user@example.com', password: 'visage-password' }]`
   */
  readonly users?: readonly VisageDexUser[];
};

/**
 * Dex token expiration and rotation settings.
 *
 * @see {@link https://dexidp.io/docs/configuration/tokens/#expiration-and-rotation-settings}
 */
export type VisageDexExpiry = {
  /**
   * Lifetime for access and ID tokens issued by Dex.
   *
   * @defaultValue `'1m'`
   */
  readonly idTokens?: string;
  /**
   * Lifetime for in-progress authorization requests.
   */
  readonly authRequests?: string;
  /**
   * Lifetime for in-progress device authorization requests.
   */
  readonly deviceRequests?: string;
  /**
   * Rotation interval for Dex signing keys.
   */
  readonly signingKeys?: string;
  /**
   * Refresh token lifetime and rotation settings.
   */
  readonly refreshTokens?: {
    /**
     * Maximum time a refresh token may go unused before it expires.
     *
     * @defaultValue `'720h'`
     */
    readonly validIfNotUsedFor?: string;
    /**
     * Absolute lifetime for refresh tokens, regardless of use.
     *
     * @defaultValue `'720h'`
     */
    readonly absoluteLifetime?: string;
    /**
     * Whether Dex should skip refresh-token rotation.
     */
    readonly disableRotation?: boolean;
    /**
     * Grace period during which a rotated refresh token may be reused.
     *
     * @defaultValue `'1s'`
     */
    readonly reuseInterval?: string;
  };
};

/**
 * Dex authentication session lifetimes.
 */
export type VisageDexSessions = {
  /**
   * Maximum session lifetime from creation.
   *
   * @defaultValue `'720h'`
   */
  readonly absoluteLifetime?: string;
  /**
   * Session idle timeout. Token refresh does not extend this deadline.
   *
   * @defaultValue `'720h'`
   */
  readonly validIfNotUsedFor?: string;
  /**
   * @defaultValue `'all'`
   */
  readonly ssoSharedWithDefault?: 'all' | 'none';
};

/**
 * Static user rendered into the Dex password database.
 */
export type VisageDexUser = {
  /**
   * Email address used as the Dex login identifier.
   *
   * @defaultValue `'user@example.com'`
   */
  readonly email: string;
  /**
   * Plain-text development password. Visage hashes this before rendering the
   * Dex config.
   *
   * @defaultValue `'visage-password'`
   */
  readonly password: string;
  /**
   * Display username. Defaults to the portion of {@link VisageDexUser.email}
   * before `@`.
   */
  readonly username?: string;
  /**
   * Stable Dex user ID. Defaults to {@link VisageDexUser.email}.
   */
  readonly userID?: string;
};

/** OAuth client configuration. */
export type VisageOAuthClient = {
  /**
   * OAuth client identifier.
   *
   * Defaults to the public origin of {@link VisageService.host} when defined.
   *
   * @defaultValue `https://localhost:9001`
   */
  readonly id?: string;

  /**
   * Token issuer URL.
   *
   * @defaultValue `https://idp.localhost:9001`
   */
  readonly issuer?: string;

  /**
   * Authorization endpoint for browser redirects.
   */
  readonly authorization?: string;
  /**
   * Token endpoint for grant redemption and token exchange.
   */
  readonly token?: string;
  /**
   * Public JWK Set URL for signature verification.
   */
  readonly jwks?: string;

  /**
   * Whether the client is public.
   *
   * @defaultValue `false`
   */
  readonly public?: boolean;
  /**
   * OAuth confidential client secret.
   *
   * @defaultValue A randomly generated secret.
   */
  readonly secret?: string;

  /**
   * Authorization code callback URL on the client origin.
   *
   * @defaultValue `https://localhost:9001/session/callback`
   */
  readonly redirectUri?: string;
};

/** OIDC client configuration. */
export type VisageOIDCClient = {
  /**
   * OAuth client identifier.
   *
   * Defaults to the public origin of {@link VisageService.host} when defined.
   *
   * @defaultValue `https://localhost:9001`
   */
  readonly id?: string;

  /**
   * Token issuer URL.
   *
   * For external issuers, operation endpoints use discovery unless
   * `authorization`, `token`, and `jwks` are set.
   *
   * @defaultValue `https://idp.localhost:9001`
   */
  readonly issuer?: string;

  /**
   * Authorization endpoint for browser redirects.
   *
   * @defaultValue `https://idp.localhost:9001/auth`
   */
  readonly authorization?: string;
  /**
   * Token endpoint for grant redemption and token exchange.
   *
   * @defaultValue `http://127.0.0.1:5556/token`
   */
  readonly token?: string;
  /**
   * Public JWK Set URL for signature verification.
   *
   * @defaultValue `http://127.0.0.1:5556/keys`
   */
  readonly jwks?: string;
  /**
   * Absolute URL for OIDC relying-party-initiated logout.
   *
   * @defaultValue `https://idp.localhost:9001/logout`
   */
  readonly end_session_endpoint?: string;

  /**
   * Whether the client may obtain a token without presenting its confidential
   * secret to the provider.
   *
   * @defaultValue `false`
   */
  readonly public?: boolean;
  /**
   * OAuth confidential client secret.
   *
   * @defaultValue A randomly generated secret.
   */
  readonly secret?: string;

  /**
   * Authorization code callback URL on the client origin.
   *
   * @defaultValue `https://localhost:9001/session/callback`
   */
  readonly redirectUri?: string;
  /**
   * URL to return to after signing out of the identity provider.
   *
   * @defaultValue `https://localhost:9001`
   */
  readonly postLogoutRedirectUri?: string;
};

/** Docker Compose service fields supported by Visage. */
type DockerComposeOptions = {
  /** Docker build context for the service. */
  readonly build?: string;
  /**
   * Container image used for the service. Required for custom services;
   * built-in managed services like `nginx` use Visage managed default images.
   */
  readonly image?: string;
  /** Command override rendered into the Compose service. */
  readonly command?: string | readonly string[];
  /** User or UID rendered into the Compose service. */
  readonly user?: string;
  /**
   * Docker security options.
   *
   * @defaultValue `['no-new-privileges:true']`
   */
  readonly security_opt?: readonly string[];
  /**
   * Linux capabilities to drop.
   *
   * @defaultValue `['ALL']`
   */
  readonly cap_drop?: readonly string[];
  /**
   * Linux capabilities to add after dropping capabilities.
   *
   * @defaultValue `undefined`
   */
  readonly cap_add?: readonly string[];
  /**
   * Mount the container root filesystem read-only.
   *
   * Defaults to true unless the service receives environment-backed secrets.
   */
  readonly read_only?: boolean;
  /** Environment variables rendered into the Compose service. */
  readonly environment?: { readonly [name: string]: string };
  /** Host environment variable names mounted at `/run/secrets/<name>`. */
  readonly secrets?: readonly string[];
  /** Compose service dependencies that should start before this service. */
  readonly depends_on?: readonly string[];
  /** Compose logging configuration. Replaces the telemetry logging defaults. */
  readonly logging?: {
    readonly driver?: string;
    readonly options?: { readonly [name: string]: string | number | boolean };
  };
  /**
   * Docker network mode rendered into the Compose service.
   *
   * @defaultValue `undefined`
   */
  readonly network_mode?: string;
  /** Published ports in Compose short syntax. */
  readonly ports?: readonly string[];
  /** Compose profiles in which the service is enabled. */
  readonly profiles?: readonly string[];
  /**
   * Compose image pull policy.
   *
   * @defaultValue `'missing'`
   */
  readonly pull_policy?: 'always' | 'build' | 'missing' | 'never';
  /** Additional host-to-IP mappings rendered into the Compose service. */
  readonly extra_hosts?: readonly string[];
  /**
   * Container restart policy.
   *
   * @defaultValue `'on-failure'`
   */
  readonly restart?: 'always' | 'no' | 'on-failure' | 'unless-stopped';
};

/**
 * Visage managed service configuration.
 *
 * A subset of Docker Compose service configuration is directly supported.
 * @see {@link DockerComposeOptions}
 */
export type VisageService = {
  /** Workload identity and access management configuration. */
  readonly client?: VisageOAuthClient | VisageOIDCClient;
  /**
   * Public hostname served by NGINX for this service. Omit to serve its
   * locations on the application's hostname. The application's session only
   * covers the application's hostname.
   */
  readonly host?: string;
  /** Mounts keyed by container target. Matching volume names share storage. */
  readonly mounts?: { readonly [name: string]: VisageMount };
  /**
   * Additional shared Docker networks.
   *
   * By default, a service gets its own private network shared with NGINX.
   * Networks are ignored when `network_mode` is set.
   */
  readonly networks?: readonly string[];
  /** Upstream override for this service. */
  readonly upstream?: VisageUpstream | false;
} & DockerComposeOptions;

/**
 * Named proxy target that NGINX routes to for one or more locations.
 */
export type VisageUpstream = VisageProxyPolicy & {
  /**
   * Hostname or Compose service name NGINX should proxy to.
   *
   * @defaultValue The upstream name.
   */
  readonly host?: string;
  /**
   * URL scheme NGINX should use when proxying to this upstream.
   *
   * @defaultValue `'https'` for remotes; `'http'` for services.
   */
  readonly scheme?: 'http' | 'https';
  /**
   * Port NGINX should proxy to on {@link VisageUpstream.host}.
   *
   * @defaultValue `80`, or `443` when {@link VisageUpstream.scheme} is `https`.
   */
  readonly port?: number;
  /**
   * Path prefix prepended to all upstream locations.
   *
   * The default prefix applies to upstreams at the app's hostname. Upstreams at
   * different hostnames are not given a default prefix.
   *
   * @defaultValue `/{name}`
   */
  readonly prefix?: string;
  /**
   * Per-path configuration on {@link VisageUpstream.host}.
   *
   * A location set to `true` uses the upstream defaults; `false` omits it.
   * Omitting `locations` mounts `/` under the resolved prefix.
   */
  readonly locations?:
    false | { readonly [path: string]: VisageProxyPolicy | boolean };
  /** Additional raw NGINX http context. */
  readonly http?: string;
};

/**
 * NGINX proxy policy for configuring an upstream or upstream location.
 */
export type VisageProxyPolicy = {
  /** Authentication behavior for this location. */
  readonly auth?: {
    /**
     * Whether requests to this location require authentication.
     *
     * @defaultValue `true` for the app host, `false` otherwise.
     */
    readonly enabled?: boolean;
    /**
     * Session token to exchange. Set to `true` or `'id'` for the ID token,
     * or `'access'` for the access token.
     *
     * @defaultValue `false`
     */
    readonly exchange?: boolean | 'id' | 'access';
    /**
     * Token forwarding behavior for the upstream `Authorization` header.
     *
     * - Set to `false` to omit a bearer token from forwarded requests.
     * - Without exchange, `true` forwards an access token to remotes or an ID
     *   token to services.
     * - With exchange enabled, omitting `forward` or setting it to `true`
     *   requests and forwards an access token.
     * - Use `'id'` or `'access'` to force a specific token kind.
     *
     * @defaultValue `false`
     */
    readonly forward?: boolean | 'id' | 'access';
  };
  /**
   * Browser request isolation policy for authenticated cookie-backed
   * locations. Set this to `false` when an upstream handles CSRF itself or
   * intentionally accepts cross-site browser requests.
   *
   * @defaultValue `true` for authenticated locations; `false` for
   * unauthenticated locations.
   */
  readonly csrf?: boolean;
  /**
   * Whether to add WebSocket proxy support for this location.
   *
   * When enabled, Visage adds `Connection` and `Upgrade` proxy headers plus
   * `proxy_http_version` and `proxy_read_timeout` directives unless the
   * location explicitly overrides them.
   *
   * @defaultValue `false`
   */
  readonly ws?: boolean;
  /**
   * Request headers to set when proxying to the upstream. Values may include
   * NGINX variables. These are merged with Visage's default proxy headers:
   * `Cookie`, `Host`, `X-Real-IP`, `X-Forwarded-For`, `X-Forwarded-Host`,
   * `X-Forwarded-Port`, and `X-Forwarded-Proto`. `Host` defaults to the public
   * hostname for services and the target hostname for remotes. It includes
   * non-default ports.
   */
  readonly headers?: { readonly [key: string]: string };
  /**
   * Additional NGINX location directives. Values may include NGINX variables.
   * String values render once; array values render once per item. These are
   * merged with Visage's default directives.
   */
  readonly directives?: { readonly [name: string]: string | readonly string[] };
};
