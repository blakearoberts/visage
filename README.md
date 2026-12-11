# Visage

Visage (`/vit·ɛdʒ/`) is a Vite plugin for local development with HMR and OIDC
session cookie lifecycle semantics.

## Getting Started

Install Visage from npm:

```console
npm install @blakearoberts/visage@latest
```

Add the plugin to `vite.config.ts`:

```ts
import { defineConfig } from 'vite';
import visage from '@blakearoberts/visage';

export default defineConfig({
  plugins: [visage()],
});
```

Start Vite normally:

```console
vite
```

By default, you can reach the app at `https://localhost:9001`. You will be
redirected to `https://idp.localhost:9001` to sign in. The default username and
password is `user@example.com` and `visage-password`.

## Why Visage

Visage is a local development harness for web apps that run behind an
auth-protected edge, where browser sessions are represented by secure cookies
backed by OIDC tokens.

Visage narrows the gap between local development, automated tests, and
production by bringing production-like session lifecycle semantics to local Vite
development without giving up HMR. That makes it practical to iterate on SSR
identity injection, session timeout recovery, lock screens, and authenticated
API calls.

Visage can also use a hosted IdP, so local frontend code can call hosted backend
APIs with real credentials. That avoids frontend-only auth mocks or backend-only
local bypasses: code can be written for production and still work locally.

## Configuration

Visage is configured through `visage(options?)` in `vite.config.ts`.

The top-level `host` and `port` configure the local Visage origin that the
browser visits:

```ts
visage({ host: 'localhost', port: 9001 });
```

### Services

Services are Docker Compose services managed by the Vite dev-server lifecycle.
By default, a service is configured with:

- an NGINX upstream with matching name and host; and,
- NGINX locations matching `/{name}` and paths under `/{name}/`.

For example, a vite app that performs, `fetch('/whoami')`, would result in a
URL, `https://localhost:9001/whoami`, and with the following configuration,
Visage will proxy the request to `http://whoami/whoami`.

```ts
visage({
  services: { whoami: { image: 'traefik/whoami' } },
});
```

### Remotes

Remotes proxy to upstreams outside the Visage-managed Compose stack. By default,
a remote is configured with:

- an NGINX upstream with matching name and host; and,
- NGINX locations matching `/{name}` and paths under `/{name}/`.

For example, a vite app that performs, `fetch('/api/v1/res/123')`, would result
in a URL, `https://localhost:9001/api/v1/res/123`, and with the following
configuration, Visage will proxy the request to,
`https://api.remote.test/api/v1/res/123`.

```ts
visage({
  remotes: { api: { host: 'api.remote.test' } },
});
```

### External IdPs

To use an external OIDC provider, configure its issuer:

```ts
visage({
  client: { issuer: 'https://idp.example.test' },
});
```

See [`VisageOptions`](packages/visage/src/types.ts) for the full option surface.

## System Block Diagram

```mermaid
flowchart LR
  browser([Browser])
  vite([Vite])
  upstreams([Upstreams])

  subgraph docker[Docker]
    nginx[NGINX]
    services([Services])
    Oauth2-Proxy
    idp(["IdP (Dex)"])

    nginx -.-> idp
    nginx -.-> Oauth2-Proxy -.-> idp
    nginx --> services
  end

  browser --> nginx
  nginx --> vite
  nginx ---> upstreams
```

## Required Tools

- [Docker](https://docs.docker.com/get-started/get-docker/) with Compose v2
  support through `docker compose`.
- [`mkcert`](https://github.com/FiloSottile/mkcert#installation) installed on
  `PATH`, or configured with `VISAGE_MKCERT=/path/to/mkcert`.

## Contributing

Contributions are welcome.

## Security Notes

Visage is local-development tooling. It starts local auth infrastructure,
terminates local HTTPS, and forwards authenticated identity or token material to
configured upstreams.

Please report suspected vulnerabilities through GitHub private vulnerability
reporting as described in [Security Policy](SECURITY.md).

Do not treat the managed Dex and OAuth2 Proxy defaults as production auth
infrastructure.

Visage's CSRF policy is the edge CSRF control for cookie-backed locations.
Application CSRF tokens are not required for ordinary same-origin SPA mutations
under this policy. App-level tokens may still be useful when a location disables
the edge policy, intentionally accepts cross-site browser requests, or needs a
token that encodes additional authorization semantics. CSP, `frame-ancestors`,
and other click-jacking controls remain application policy.

## TO-DO

- [ ] Support [runtime config reloads](docs/config-reload.md).
- [ ] Support [Dex connectors](https://dexidp.io/docs/connectors/).
- [ ] Support [Local HTTP Mode](docs/local-http-mode.md).
- [ ] Support subject-token exchange with client attribution and audience trust
      (RFC 8693 without actor-based delegation) using Dex as the default
      authorization server acting as an STS.
- [ ] Support
      [joint session and API grant authorization](docs/joint-authorization.md)
      via public-client ACF + PKCE in Web Workers, requiring both a DPoP-bound
      API token and a matching edge RP session for sensitive or mutating
      requests.
