# Simple Example

Run `npm run dev --workspace examples/simple` from the repository root and open
`https://localhost:9001`. Sign in with `user@example.com` / `visage-password`.

## System Block Diagram

```mermaid
flowchart LR
  Browser
  NGINX
  Oauth2-Proxy
  Vite
  Dex
  Whoami

  Browser --> NGINX
  NGINX -->|/session| Oauth2-Proxy
  Oauth2-Proxy -->|"/token (OIDC)"| Dex
  NGINX -->|/| Vite
  NGINX -->|/whoami/| Whoami
  NGINX -->|"/token (exchange)"| Dex
  NGINX -->|/userinfo| Dex
```
