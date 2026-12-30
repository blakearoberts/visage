import { mkdirSync, writeFileSync } from 'node:fs';
import { isIP } from 'node:net';
import { join } from 'node:path';

import { Eta } from 'eta';

import { clientSecretName, type VisageConfig } from '../config.ts';

const template = `
load_module /usr/lib/nginx/modules/ngx_http_js_module.so;
<%_ if (it.telemetry) { %>
load_module /usr/lib/nginx/modules/ngx_otel_module.so;
<%_ } %>

js_load_http_native_module modules/qjs_bundle_loader.so as bundle-loader;

pid /tmp/nginx.pid;

events {}

http {
    include /etc/nginx/conf.d/*.conf;

    js_engine qjs;
    js_import visage from /etc/nginx/visage/index.js;
    js_import edge_key from /etc/nginx/visage/edge-key.js;
    js_shared_dict_zone zone=edge_key:32k;
    js_shared_dict_zone zone=client_secrets:32k;
    js_shared_dict_zone zone=oidc_providers:128k timeout=1h evict;
    js_set $edge_key edge_key;

    <%_ if (it.telemetry) { %>
    include http.d/otel.conf;
    <%_ } %>

    # Disable IPv6 DNS lookup. Docker Desktop (com.docker.backend), doesn't
    # support IPv6 traffic translation to host loopback.
    resolver 127.0.0.11 ipv6=off;

    geo $visage_dollar { default "$"; }

    # Configure access log format.
    log_format access_log_format escape=json
        '{"timestamp":"$time_iso8601","http.response.status_code":$status,'
        '"user.name":"$visage_claim_sub","http.request.method":"$request_method",'
        '"url.original":"$request_uri"}';

    map "$http_host $request_port" $request_authority {
        "~^ "          "";
        "~ (?:443)?$"  $host;
        default        $host:$request_port;
    }

    # Allow WebSockets (Vite HMR).
    map $http_upgrade $connection_upgrade {
        default upgrade;
        ''      close;
    }

    # Fetch Metadata CSRF guard for cookie auth locations.
    map $request_method $csrf_method {
        default  unsafe;
        GET      safe;
        HEAD     safe;
        OPTIONS  safe;
    }
    map "$public_origin $http_origin" $csrf_origin {
        default           invalid;
        "~^[^ ]+ $"       absent;
        "~*^([^ ]+) \\1$"  match;
    }
    map "$public_origin $http_referer" $csrf_referer {
        default                    invalid;
        "~^[^ ]+ $"                absent;
        "~^([^ ]+) \\1(?:[/?#]|$)"  match;
    }
    map "$csrf_method:$csrf_origin:$csrf_referer" $csrf_fallback {
        default             deny;
        "~^safe:.*:.*$"     allow;
        unsafe:match:match  allow;
        unsafe:match:absent allow;
        unsafe:absent:match allow;
    }
    map "$request_method:$http_sec_fetch_mode:$http_sec_fetch_dest" $csrf_doc_nav {
        default               0;
        GET:navigate:document 1;
    }
    map "$http_sec_fetch_site:$csrf_doc_nav" $csrf_fetch_metadata {
        default                       fallback;
        "~^(same-origin|none):(0|1)$" allow;
        "~^(same-site|cross-site):1$" allow;
        "~^(same-site|cross-site):0$" deny;
    }
    map "$csrf_fetch_metadata:$csrf_fallback" $csrf_reject {
        default        1;
        allow:deny     0;
        allow:allow    0;
        fallback:allow 0;
    }

    <%_ for (const upstream of it.upstreams) { %>
    <%_ if (upstream.http) { %>
    <%~ it.indent(upstream.http).trimStart() %>
    <%_ } %>

    upstream <%~ upstream.name %> {
        <%_ if (upstream.resolve) { %>
        zone <%~ upstream.name %> 64k;
        server <%~ upstream.host %>:<%~ upstream.port %> resolve;
        <%_ } else { %>
        server <%~ upstream.host %>:<%~ upstream.port %>;
        <%_ } %>
    }
    <%_ } %>

    <%_ for (const server of it.servers) { %>
    server {
        listen <%~ server.port %> ssl;
        server_name <%~ server.url.hostname %>;

        if ($request_authority != <%~ server.url.host %>) {
            return 404;
        }

        # Evaluate CSRF before regex locations populate their captures.
        set $public_origin <%~ server.url.origin %>;
        set $csrf_rejected $csrf_reject;

        error_page 497 = @https_redirect;
        location @https_redirect {
            if ($request_authority != <%~ server.url.host %>) {
                return 404;
            }
            return 301 <%~ server.url.origin %>$request_uri;
        }

        ssl_certificate     certs/tls.crt;
        ssl_certificate_key certs/tls.key;

        proxy_ssl_trusted_certificate /etc/ssl/certs/ca-certificates.crt;
        proxy_ssl_conf_command        VerifyCAFile /etc/ssl/certs/ca-certificates.crt;
        proxy_ssl_conf_command        VerifyCAFile /etc/nginx/certs/ca.crt;
        proxy_ssl_verify              on;
        proxy_ssl_verify_depth        3;

        access_log /var/log/nginx/access.log access_log_format;

        <%_ if (server.url.hostname === it.hostname) { %>
        include /etc/nginx/visage/session.conf;
        set $session_issuer <%~ it.quote(it.client.issuer) %>;
        set $session_client_id <%~ it.quote(it.client.id) %>;
        <%_ if (it.clientSecretFile) { %>
        set $session_client_secret_file <%~ it.quote(it.clientSecretFile) %>;
        <%_ } %>
        set $session_cookie_name <%~ it.quote(it.cookie.name) %>;
        set $session_cookie_expire <%~ it.cookie.expire %>;
        set $session_cookie_path <%~ it.quote(it.cookie.path) %>;
        <%_ if (it.cookie.domain) { %>
        set $session_cookie_domain <%~ it.quote(it.cookie.domain) %>;
        <%_ } %>
        set $session_scope <%~ it.quote(it.scope) %>;
        set $session_redirect_uri <%~ it.quote(it.client.redirectUris[0]) %>;
        <%_ if (it.client.authorization && it.client.token && it.client.jwks) { %>
        set $session_authorization_endpoint <%~ it.quote(it.client.authorization) %>;
        set $session_token_endpoint <%~ it.quote(it.client.token) %>;
        set $session_jwks_uri <%~ it.quote(it.client.jwks) %>;
        <%_ } %>
        <%_ if (it.client.end_session_endpoint) { %>
        set $end_session_endpoint <%~ it.quote(it.client.end_session_endpoint) %>;
        set $post_logout_redirect_uri <%~ it.quote(it.client.postLogoutRedirectUris[0]) %>;
        <%_ } %>
        <%_ } %>

        <%_ for (const location of server.locations) { %>
        location <%~ location.path %> {
            <%_ if (it.telemetry) { %>
            <%_ if (location.ws) { %>
            otel_trace off;
            <%_ } else { %>
            otel_span_name "$request_method <%~ location.target %>";
            otel_span_attr service.peer.name "<%~ location.upstream %>";
            <%_ } %>

            <%_ } %>

            <%_ if (location.csrf) { %>
            add_header Vary "Sec-Fetch-Site, Sec-Fetch-Mode, Sec-Fetch-Dest, Origin, Referer" always;
            if ($csrf_rejected) {
                return 403;
            }

            <%_ } %>
            <%_ if (location.auth?.enabled) { %>
            <%_ if (location.auth.exchange && location.auth.forward) { %>
            js_access visage.exchange;
            <%_ if (it.dex) { %>
            set $exchange_scope <%~ it.quote('audience:server:client_id:' + location.audience) %>;
            set $exchange_params "connector_id=<%~ location.auth.exchange %>-issuer";
            <%_ } else { %>
            set $exchange_params "audience=<%~ encodeURIComponent(location.audience) %>";
            <%_ } %>
            set $visage_exchange <%~ location.auth.exchange %>;
            <%_ } else { %>
            js_access visage.session;
            <%_ } %>
            <%_ if (location.auth.forward) { %>
            set $visage_forward <%~ location.auth.forward %>;
            <%_ } %>
            <%_ } %>
            <%_ for (const [header, value] of Object.entries(location.headers)) { %>
            proxy_set_header <%~ header %> <%~ value %>;
            <%_ } %>
            <%_ for (const [directive, values] of Object.entries(location.directives ?? {})) { %>
                <%_ for (const value of values) { %>
            <%~ directive %><%~ value === '' ? '' : ' ' + value %>;
                <%_ } %>
            <%_ } %>
            <%_ if (!location.directives.js_content?.length) { %>
            <%_ if (location.ssl) { %>
            proxy_ssl_server_name on;
            proxy_ssl_name        <%~ location.ssl.name %>;
            <%_ } %>
            proxy_pass <%~ location.proxyPass %>;
            <%_ } %>
        }
        <%_ } %>
    }
    <%_ } %>
}
`;

export function writeNginxAssets(config: VisageConfig): void {
  const directory = join(config.cache, config.files.nginx);
  mkdirSync(directory, { recursive: true });

  const file = join(directory, 'nginx.conf');
  const render = renderNginxConfig(config);
  writeFileSync(file, render, 'utf-8');
}

function indent(text: string, amount = 4): string {
  const lines = text.split('\n');
  const indent = Math.min(
    ...lines.filter((line) => line.trim()).map((line) => line.search(/\S/)),
  );
  return lines
    .map((line) => (line.trim() ? ' '.repeat(amount) + line.slice(indent) : ''))
    .join('\n')
    .replace(/^\n+|\n+$/g, '');
}

function quote(value: string) {
  return JSON.stringify(value).replaceAll('$', '${visage_dollar}');
}

function renderNginxConfig(config: VisageConfig): string {
  const upstreams = [
    ['app', config.app.upstream, config.app.host] as const,
    ...Object.entries(config.services).flatMap(([name, { upstream, host }]) => {
      if (upstream === undefined) return [];
      return [[name, upstream, host ?? config.app.host] as const];
    }),
    ...Object.entries(config.remotes).map(
      ([name, upstream]) => [name, upstream, config.app.host] as const,
    ),
  ];
  return new Eta({ autoTrim: false }).renderString(template, {
    indent,
    quote,
    client: config.app.client,
    clientSecretFile: config.app.client.public
      ? undefined
      : `/run/secrets/${clientSecretName(config.app.client)}`,
    dex: Boolean(config.dex),
    telemetry: config.telemetry,
    hostname: config.app.host,
    cookie: config.app.cookie,
    scope: config.app.scopes.join(' '),
    upstreams: upstreams.map(([name, upstream]) => ({
      name,
      host: upstream.host,
      port: upstream.port,
      http: upstream.http,
      resolve:
        upstream.host === 'host.docker.internal'
          ? process.platform !== 'linux'
          : isIP(upstream.host) === 0,
    })),
    servers: config.hosts.map((host) => ({
      port: config.app.port,
      url: new URL(`https://${host}:${config.app.port}`),
      locations: upstreams
        .filter(([, , publicHost]) => publicHost === host)
        .flatMap(([name, upstream]) =>
          Object.entries(upstream.locations).map(([path, location]) => ({
            ...location,
            path,
            target: path.replace(/^(?:\^~|~\*|[=~])\s*/, ''),
            upstream: name,
            audience: upstream.client?.id ?? config.services[name]?.client?.id,
            proxyPass: `${upstream.scheme}://${name}`,
            ssl: upstream.scheme === 'https' ? { name: upstream.host } : false,
          })),
        ),
    })),
  });
}
