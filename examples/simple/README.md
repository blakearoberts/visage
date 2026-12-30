# Simple Example

Run `npm run dev --workspace examples/simple` from the repository root and open
`https://localhost:9001`. Sign in with `user@example.com` / `visage-password`.

- `/whoami` exchanges the session ID token for an access token with
  `http://whoami` in its audience. The demo service echoes the bearer token back
  to the browser. Keep this endpoint local.
- `/session/userinfo` forwards the original session access token to Dex's
  `/userinfo` endpoint.

## System Block Diagram

```mermaid
flowchart LR
  Browser
  NGINX
  Vite
  Dex
  Whoami

  Browser --> NGINX
  NGINX -->|"/token (OIDC)"| Dex
  NGINX -->|/| Vite
  NGINX -->|"/token (exchange)"| Dex
  NGINX -->|"/whoami (exchanged access token)"| Whoami
  NGINX -->|"/userinfo (session access token)"| Dex
```
