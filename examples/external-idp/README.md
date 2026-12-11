# External IdP Example

This example configures a public OIDC client with the issuer of an external Dex
instance. OAuth2 Proxy fetches `/.well-known/openid-configuration` from that
issuer to discover the authorization, token, and signing-key endpoints.

```mermaid
flowchart LR
  Browser
  NGINX
  Oauth2-Proxy
  Vite
  IdP["External IdP (Dex)"]
  Whoami

  Browser --> NGINX
  NGINX --> Oauth2-Proxy
  Oauth2-Proxy --> IdP
  NGINX --> Vite
  NGINX --> Whoami
  NGINX --> IdP
```
