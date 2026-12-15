# Visage NGINX

Composable NGINX JavaScript (njs) middleware for OAuth and OIDC authentication
and authorization flows.

## Getting Started

```nginx
http {
    resolver 127.0.0.11 ipv6=off; # Docker DNS
    js_engine qjs;
    js_shared_dict_zone zone=client_secrets:32k;
    js_import visage from /etc/nginx/visage/index.js;

    server {
        listen 80;
        include /etc/nginx/visage/session.conf;

        set $session_client_id http://localhost;
        set $session_client_secret_file /run/secrets/VISAGE_IDP_LOCALHOST_APP_CLIENT_SECRET;

        location / {
            js_access        visage.session;

            proxy_set_header Cookie "";
            proxy_set_header Authorization $visage_authorization;
            proxy_pass       http://app;
        }

        location /public/ {
            proxy_set_header Cookie "";
            proxy_set_header Authorization "";
            proxy_pass       http://assets;
        }

        location /api/ {
            js_access visage.exchange;

            set $exchange_endpoint  http://idp.localhost/token;
            set $visage_exchange    id;
            set $visage_forward     access;

            proxy_set_header     Cookie "";
            proxy_set_header     Authorization $visage_authorization;
            set $exchange_params "audience=http://resources";
            proxy_pass           http://resources;
        }
    }
}
```

See the [E2E harness](./test-e2e/nginx.conf) for the full NGINX configuration.

## Policies

### OIDC Application Cookie Session (oauth2-proxy)

```nginx
include /etc/nginx/visage/session.conf;

location / {
    js_access visage.session;

    proxy_set_header Cookie "";
    proxy_pass       http://app;
}
```

### Token Exchange

Set `$visage_exchange` to the subject token kind and `$visage_forward` to the
requested token kind. The subject token is exchanged for the requested token.
The request token is forwarded to the upstream.

```nginx
js_shared_dict_zone zone=client_secrets:32k;

server {
    listen 80;
    include /etc/nginx/visage/session.conf;

    set $session_client_id http://localhost;
    set $session_client_secret_file /run/secrets/VISAGE_IDP_LOCALHOST_APP_CLIENT_SECRET;
    set $exchange_endpoint  http://idp.localhost/token;
    set $exchange_params    "connector_id=dex-issuer";

    location /api/ {
        js_access visage.exchange;

        set $visage_exchange id;
        set $visage_forward  access;

        proxy_set_header Cookie "";
        proxy_set_header Authorization $visage_authorization;

        set $exchange_scope  audience:server:client_id:http://resources;
        proxy_pass           http://resources;
    }
}
```
