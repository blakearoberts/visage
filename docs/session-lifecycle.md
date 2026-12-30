# Session Lifecycle

## Authorization Code Flow (ACF)

```mermaid
sequenceDiagram
  participant Browser
  participant NGINX
  participant IdP as OIDC provider
  participant Upstream

  Browser->>NGINX: Fetch <URL>
  NGINX-->>Browser: 302 /session/login?rd=<URL>
  Browser->>NGINX: GET /session/login?rd=<URL>
  NGINX-->>Browser: Set pending login cookie and redirect to authorization endpoint
  Browser->>IdP: Authorization request
  IdP-->>Browser: 302 /session/callback?code=...
  Browser->>NGINX: GET /session/callback?code=...
  NGINX->>IdP: token redemption via authorization code grant
  IdP-->>NGINX: ID token, access token, refresh token
  NGINX-->>Browser: Set-Cookie <session>#59; 302 <URL>
  Browser->>NGINX: Fetch <URL>
  NGINX->>Upstream: proxy_pass Fetch <URL>
  Upstream-->>NGINX: response
  NGINX-->>Browser: pass
```

## Session Refresh

```mermaid
sequenceDiagram
  participant Browser
  participant NGINX
  participant IdP as OIDC provider
  participant Upstream

  Browser->>NGINX: Fetch <URL>
  NGINX->>IdP: POST /token with refresh token
  IdP-->>NGINX: Access token and optional ID and refresh tokens
  NGINX->>Upstream: proxy_pass Fetch <URL>
  Upstream-->>NGINX: response
  NGINX-->>Browser: Set-Cookie <session>#59; response
```

## Reauthentication via ACF Popup

```mermaid
sequenceDiagram
  participant Browser
  participant Popup as Reauth popup
  participant NGINX
  participant IdP as OIDC provider
  participant Upstream

  Browser->>NGINX: Fetch <URL>
  NGINX-->>Browser: 401 Unauthorized
  Browser-->>Browser: Show lock screen and queue requests

  Browser->>Popup: Open /session/login?rd=/?reauth
  Note over Popup,IdP: ACF via Popup
  Popup->>NGINX: GET /session/login?rd=/?reauth
  NGINX-->>Popup: Set pending login cookie and redirect to authorization endpoint
  Popup->>IdP: Authorization request
  IdP-->>Popup: 302 /session/callback?code=...
  Popup->>NGINX: GET /session/callback?code=...
  NGINX->>IdP: token redemption via authorization code grant
  IdP-->>NGINX: ID token, access token, refresh token
  NGINX-->>Popup: Set-Cookie <session>#59; 302 /?reauth
  Popup->>NGINX: GET /?reauth
  NGINX->>Upstream: proxy_pass GET /?reauth
  Upstream-->>NGINX: response
  NGINX-->>Popup: pass
  Popup-->>Browser: Broadcast session ready
  Popup-->>Popup: Close

  Note over Browser,Popup: Session resumes
  Browser-->>Browser: Hide lock screen
  Browser->>NGINX: Refetch <URL>
  NGINX->>Upstream: proxy_pass Refetch <URL>
  Upstream-->>NGINX: response
  NGINX-->>Browser: pass
```

## Managed Dex Sign-out

```mermaid
sequenceDiagram
  participant Browser
  participant NGINX
  participant Dex

  Browser->>NGINX: GET /session/logout
  NGINX-->>Browser: Clear session cookie and redirect to Dex with id_token_hint
  Browser->>Dex: GET /logout
  Dex-->>Browser: Clear Dex session and redirect to the application
  Browser->>NGINX: GET /
```
