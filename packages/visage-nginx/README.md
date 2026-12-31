# Visage NGINX

Composable NGINX JavaScript (njs) middleware for OAuth and OIDC authentication
and authorization flows.

## Roles

Visage serves three roles at the application edge.

- **OIDC relying party** — Visage may validate the ID token to authenticate the
  user and establish the application session.
- **Application resource server** — Visage may validate the application's access
  token at login and refresh.
- **Backend for frontend (BFF)** — Visage may act as an OAuth client when
  proxying requests to upstream APIs. Visage may exchange a session credential
  for an upstream token. The upstream server validates the exchanged token.

```mermaid
flowchart
    subgraph app["https://app.example.com"]
        visage["Visage NGINX"] -->|X-Auth-Request-User: $visage_claim_sub | assets[("http://app.localhost")]
    end

    browser(["Browser"])

    subgraph iss["https://iss.example.com"]
        direction TB
        az["Authorization Server (AS)"]
        idp["Identity Provider (IdP)"]
        sts["Security Token Service (STS)"]
    end

    res[("https://private.userdata (resource server)")]

    app -->|"aud: https://private.userdata<br/>azp: https://app.example.com"| res
    app -->|OIDC| iss
    app -->|signing keys| iss
    app -->|token exchange| iss
    browser -->|session cookie| app
    browser -->|login| iss
    res -->|signing keys| iss
```

## Getting Started

```nginx
http {
    resolver 127.0.0.11 ipv6=off; # Docker DNS
    js_engine qjs;
    js_shared_dict_zone zone=client_secrets:32k;
    js_shared_dict_zone zone=oidc_providers:128k timeout=1h evict;
    js_import visage from /etc/nginx/visage/index.js;

    server {
        listen 80;
        include /etc/nginx/visage/session.conf;

        set $session_issuer https://idp.localhost;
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

            set $exchange_endpoint  https://idp.localhost/token;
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

See the [E2E harness](./test-e2e/exchange/nginx.conf) for the full NGINX
configuration.

## Policies

### OIDC application session

```nginx
include /etc/nginx/visage/session.conf;
set $session_issuer https://idp.localhost;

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
js_shared_dict_zone zone=oidc_providers:128k timeout=1h evict;

server {
    listen 80;
    include /etc/nginx/visage/session.conf;

    set $session_issuer https://idp.localhost;
    set $session_client_secret_file /run/secrets/VISAGE_IDP_LOCALHOST_APP_CLIENT_SECRET;
    set $exchange_endpoint  https://idp.localhost/token;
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

## QuickJS Bundle Loader

Load versioned JavaScript bundles without reloading NGINX.

```nginx
load_module modules/ngx_http_js_module.so;
js_load_http_native_module modules/qjs_bundle_loader.so as bundle-loader;

events {}
http {
    js_engine qjs;
    js_import render from /etc/nginx/visage/render.js;

    server {
        listen 80;

        location = / {
            subrequest_output_buffer_size 256k;
            js_content render;
        }
        location = /index.html {
            internal;
            proxy_pass_request_headers off;
            proxy_pass_request_body    off;
            proxy_pass http://assets;
        }
        location / {
            proxy_pass http://assets;
        }
    }
}
```

Import `load` from `bundle-loader` in a custom handler or use the built-in
[SSR handler](./src/render.ts).

The version must be exactly 16 lowercase hexadecimal characters.

## Requirements

This inventory covers the OIDC relying party and its NGINX middleware.

### Provenance

The Provenance column lists the primary source first. Standards take precedence
over Dex or Visage, guiding requirements and implementation together.

- **Dex** — A convention of the token issuer implementation, Dex.
- **OIDC** — An OpenID Connect 1.0 specification standard.
- **RFC \<number>** — An IETF specification standard.
- **Visage** — A Visage project default or explicit design contract.

### Status

The Status column reflects how the current implementation meets each
requirement. 🟢 means fully met, 🟡 means partially met, and 🔴 means unmet.

### Description

The Description column defines the requirement linking to relevant standards
when applicable. Additional sources identify independent obligations. The linked
sections may leave specific policy choices to Visage as implementation details.

### Table of requirements

| ID                    | Category               | Provenance     | Status | Description                                                                                                                                                                                                                                                                                                                    | Unit tests                                                                                                                         | E2E tests                                        |
| --------------------- | ---------------------- | -------------- | :----: | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------ |
| <a id="req-1">1</a>   | Authorization callback | RFC 6749       |   🟡   | [§4.1.2](https://www.rfc-editor.org/rfc/rfc6749.html#section-4.1.2) Return HTTP 400 for missing or malformed required authorization callback parameters.                                                                                                                                                                       | [login:162](./test/login.test.ts#L162)                                                                                             | —                                                |
| <a id="req-2">2</a>   | Authorization callback | RFC 6749       |   🟢   | [§4.1.3](https://www.rfc-editor.org/rfc/rfc6749.html#section-4.1.3) Use the original redirect URI during code redemption                                                                                                                                                                                                       | [login:82](./test/login.test.ts#L82)                                                                                               | —                                                |
| <a id="req-3">3</a>   | Authorization callback | RFC 6749       |   🔴   | [§4.1.2.1](https://www.rfc-editor.org/rfc/rfc6749.html#section-4.1.2.1) Handle authorization endpoint error responses as OAuth errors                                                                                                                                                                                          | —                                                                                                                                  | —                                                |
| <a id="req-4">4</a>   | Authorization callback | RFC 6749       |   🟢   | [§5.2](https://www.rfc-editor.org/rfc/rfc6749.html#section-5.2) Return HTTP 400 when authorization code redemption fails with `invalid_grant`.                                                                                                                                                                                 | [login:126](./test/login.test.ts#L126)                                                                                             | —                                                |
| <a id="req-5">5</a>   | Authorization callback | RFC 9700       |   🟢   | [§2.1](https://www.rfc-editor.org/rfc/rfc9700.html#section-2.1) Protect authorization callbacks against CSRF by validating single-use state bound to the initiating browser.                                                                                                                                                   | [login:65](./test/login.test.ts#L65)                                                                                               | —                                                |
| <a id="req-6">6</a>   | Authorization callback | OIDC           |   🟢   | [§3.1.3.3](https://openid.net/specs/openid-connect-core-1_0.html#TokenResponse) Require both an access token and an ID token on successful OIDC authorization code redemption.                                                                                                                                                 | —                                                                                                                                  | —                                                |
| <a id="req-7">7</a>   | Authorization callback | OIDC           |   🟢   | [§3.1.3.7](https://openid.net/specs/openid-connect-core-1_0.html#IDTokenValidation) Validate the ID token’s `nonce` against the nonce sent in the authorization request.                                                                                                                                                       | [jwt:48](./test/jwt.test.ts#L48)                                                                                                   | —                                                |
| <a id="req-8">8</a>   | Authorization callback | OIDC           |   🟢   | [§2](https://openid.net/specs/openid-connect-session-1_0.html#CreatingUpdatingSessions) Establish an authenticated session after validating the ID token                                                                                                                                                                       | —                                                                                                                                  | —                                                |
| <a id="req-9">9</a>   | Authorization callback | Visage         |   🟢   | Reject missing pending login cookies with 403                                                                                                                                                                                                                                                                                  | [login:65](./test/login.test.ts#L65)                                                                                               | —                                                |
| <a id="req-10">10</a> | Concurrency            | RFC 6265       |   🟢   | [§4.1.1](https://www.rfc-editor.org/rfc/rfc6265.html#section-4.1.1) Preserve the session cookie when a concurrent request may have renewed the session.                                                                                                                                                                        | [session:311](./test/session.test.ts#L311)                                                                                         | —                                                |
| <a id="req-11">11</a> | Configuration          | RFC 6749       |   🟢   | [§10.9](https://www.rfc-editor.org/rfc/rfc6749.html#section-10.9) Verify HTTPS server certificates against trusted certificate authorities                                                                                                                                                                                     | —                                                                                                                                  | —                                                |
| <a id="req-12">12</a> | Configuration          | RFC 6749       |   🟢   | [§2.3.1](https://www.rfc-editor.org/rfc/rfc6749.html#section-2.3.1), [§4.1.3](https://www.rfc-editor.org/rfc/rfc6749.html#section-4.1.3) Support confidential OAuth clients using `client_secret_basic` and public clients using their client ID without client authentication.                                                | [oauth:12](./test/oauth.test.ts#L12), [oauth:40](./test/oauth.test.ts#L40)                                                         | —                                                |
| <a id="req-13">13</a> | Configuration          | Visage         |   🟢   | Configure the issuer through `$session_issuer`, defaulting to `https://idp.localhost:9001`                                                                                                                                                                                                                                     | —                                                                                                                                  | —                                                |
| <a id="req-14">14</a> | Configuration          | Visage         |   🟢   | Use a workload’s addressable origin as its default identity for OAuth client identification and token audience validation.                                                                                                                                                                                                     | —                                                                                                                                  | —                                                |
| <a id="req-15">15</a> | Configuration          | Visage         |   🟢   | Default cookie name to `__Host-sess`                                                                                                                                                                                                                                                                                           | —                                                                                                                                  | —                                                |
| <a id="req-16">16</a> | Configuration          | Visage         |   🟢   | Read confidential client secrets from configured files and share cached secrets across workers                                                                                                                                                                                                                                 | [secret:8](./test/secret.test.ts#L8)                                                                                               | —                                                |
| <a id="req-17">17</a> | Configuration          | Visage         |   🟢   | Read a base64url-encoded 32-byte cookie secret from `/run/secrets/VISAGE_COOKIE_SECRET`                                                                                                                                                                                                                                        | —                                                                                                                                  | —                                                |
| <a id="req-18">18</a> | Cookie persistence     | RFC 4648       |   🟢   | [§3.5](https://www.rfc-editor.org/rfc/rfc4648.html#section-3.5) Require canonical base64url encoding for cookies                                                                                                                                                                                                               | [cookie:91](./test/cookie.test.ts#L91)                                                                                             | —                                                |
| <a id="req-19">19</a> | Cookie persistence     | RFC 6265       |   🟢   | [§5.2.2](https://www.rfc-editor.org/rfc/rfc6265.html#section-5.2.2) Clear a cookie using `Max-Age=0`                                                                                                                                                                                                                           | [session:58](./test/session.test.ts#L58)                                                                                           | —                                                |
| <a id="req-20">20</a> | Cookie persistence     | RFC 6265       |   🟢   | [§8.3](https://www.rfc-editor.org/rfc/rfc6265.html#section-8.3) Protect cookie contents with authenticated encryption                                                                                                                                                                                                          | [cookie:36](./test/cookie.test.ts#L36), [cookie:80](./test/cookie.test.ts#L80)                                                     | —                                                |
| <a id="req-21">21</a> | Cookie persistence     | RFC 6265       |   🟢   | [§3.1](https://www.rfc-editor.org/rfc/rfc6265.html#section-3.1) Preserve existing `Set-Cookie` fields when issuing or clearing cookies                                                                                                                                                                                         | —                                                                                                                                  | —                                                |
| <a id="req-22">22</a> | Cookie persistence     | RFC 6265       |   🟢   | [§4.1.2](https://www.rfc-editor.org/rfc/rfc6265.html#section-4.1.2), [§5.3](https://www.rfc-editor.org/rfc/rfc6265.html#section-5.3) Issue host-only cookies with `Secure`, `HttpOnly`, `SameSite=Lax`, and `Path=/`                                                                                                           | —                                                                                                                                  | —                                                |
| <a id="req-23">23</a> | Cookie persistence     | Visage         |   🟢   | Preserve sessions across NGINX restarts and replicas that share the same cookie secret and session configuration                                                                                                                                                                                                               | —                                                                                                                                  | [exchange:195](./test-e2e/exchange.test.ts#L195) |
| <a id="req-24">24</a> | Cookie persistence     | Visage         |   🟢   | Default to a renewable 30-day cookie lifetime. Issue a browser session cookie when `$session_cookie_expire` is `0`.                                                                                                                                                                                                            | [cookie:113](./test/cookie.test.ts#L113)                                                                                           | —                                                |
| <a id="req-25">25</a> | Cookie persistence     | Visage         |   🟢   | Bind encrypted cookies to the issuer, client ID, cookie name, and expiration time, and enforce expiration independently of the browser                                                                                                                                                                                         | [cookie:51](./test/cookie.test.ts#L51), [cookie:106](./test/cookie.test.ts#L106)                                                   | —                                                |
| <a id="req-26">26</a> | Failure handling       | RFC 9110       |   🟡   | [§15.5.2](https://www.rfc-editor.org/rfc/rfc9110.html#section-15.5.2-1) Return HTTP 401 for unauthenticated requests other than GET or HEAD document navigations and include a `WWW-Authenticate` challenge applicable to the target resource in every generated 401 response.                                                 | [session:119](./test/session.test.ts#L119), [session:134](./test/session.test.ts#L134), [session:149](./test/session.test.ts#L149) | —                                                |
| <a id="req-27">27</a> | Failure handling       | RFC 9110       |   🟡   | [§15.6.3](https://www.rfc-editor.org/rfc/rfc9110.html#section-15.6.3-1) Return 502 for invalid upstream responses                                                                                                                                                                                                              | [exchange:145](./test/exchange.test.ts#L145)                                                                                       | —                                                |
| <a id="req-28">28</a> | Failure handling       | Visage         |   🟢   | Preserve session cookies on temporary issuer failures                                                                                                                                                                                                                                                                          | —                                                                                                                                  | —                                                |
| <a id="req-29">29</a> | Failure handling       | Visage         |   🟢   | Return HTTP 403 for valid OAuth error responses from the STS.                                                                                                                                                                                                                                                                  | [exchange:126](./test/exchange.test.ts#L126)                                                                                       | —                                                |
| <a id="req-30">30</a> | Issuer discovery       | OIDC           |   🟢   | [§4.3](https://openid.net/specs/openid-connect-discovery-1_0.html#ProviderConfigurationValidation) Require the discovered issuer to exactly match the configured issuer                                                                                                                                                        | [oidc:46](./test/oidc.test.ts#L46)                                                                                                 | —                                                |
| <a id="req-31">31</a> | Issuer discovery       | OIDC           |   🟢   | [§4.1](https://openid.net/specs/openid-connect-discovery-1_0.html#ProviderConfigurationRequest) Discover provider metadata using the OpenID Connect Discovery protocol.                                                                                                                                                        | [oidc:36](./test/oidc.test.ts#L36)                                                                                                 | —                                                |
| <a id="req-32">32</a> | Issuer discovery       | OIDC           |   🟢   | [§3](https://openid.net/specs/openid-connect-discovery-1_0.html#ProviderMetadata), [§2.1](https://openid.net/specs/openid-connect-rpinitiated-1_0.html#OPMetadata) Require authorization, token, and JWKS endpoints in provider metadata and accept an optional end-session endpoint.                                          | —                                                                                                                                  | —                                                |
| <a id="req-33">33</a> | Issuer discovery       | OIDC           |   🟢   | [§3](https://openid.net/specs/openid-connect-discovery-1_0.html#ProviderMetadata) Require HTTPS endpoints for HTTPS issuers                                                                                                                                                                                                    | [oidc:57](./test/oidc.test.ts#L57)                                                                                                 | —                                                |
| <a id="req-34">34</a> | Issuer discovery       | Visage         |   🟢   | Validate and reuse provider metadata and signing keys across requests by issuer and JWKS URI                                                                                                                                                                                                                                   | [jwt:187](./test/jwt.test.ts#L187), [oidc:68](./test/oidc.test.ts#L68)                                                             | —                                                |
| <a id="req-35">35</a> | JWKS and rotation      | RFC 7517       |   🟢   | [§4](https://www.rfc-editor.org/rfc/rfc7517.html#section-4) Select a signing key from the issuer’s JWKS that matches the JWT’s `kid` and whose optional `use` and `alg` attributes permit signature verification.                                                                                                              | [jwt:136](./test/jwt.test.ts#L136)                                                                                                 | —                                                |
| <a id="req-36">36</a> | JWKS and rotation      | OIDC           |   🟢   | [§10.1.1](https://openid.net/specs/openid-connect-core-1_0.html#RotateSigKeys) Fetch keys from the discovered JWKS URI                                                                                                                                                                                                         | [jwt:136](./test/jwt.test.ts#L136)                                                                                                 | —                                                |
| <a id="req-37">37</a> | JWKS and rotation      | OIDC           |   🟢   | [§10.1.1](https://openid.net/specs/openid-connect-core-1_0.html#RotateSigKeys) Reload keys when an unknown `kid` is encountered                                                                                                                                                                                                | [jwt:204](./test/jwt.test.ts#L204)                                                                                                 | —                                                |
| <a id="req-38">38</a> | JWT verification       | RFC 7515       |   🟢   | [§7.1](https://www.rfc-editor.org/rfc/rfc7515.html#section-7.1) Require signed JWTs using JWS Compact Serialization.                                                                                                                                                                                                           | —                                                                                                                                  | —                                                |
| <a id="req-39">39</a> | JWT verification       | RFC 7519       |   🟢   | [§4.1.3](https://www.rfc-editor.org/rfc/rfc7519.html#section-4.1.3) Validate the intended JWT audience in either string or array form                                                                                                                                                                                          | [jwt:72](./test/jwt.test.ts#L72), [jwt:99](./test/jwt.test.ts#L99)                                                                 | —                                                |
| <a id="req-40">40</a> | JWT verification       | RFC 7519       |   🟢   | [§4.1.5](https://www.rfc-editor.org/rfc/rfc7519.html#section-4.1.5) Enforce `nbf` when present                                                                                                                                                                                                                                 | [jwt:90](./test/jwt.test.ts#L90)                                                                                                   | —                                                |
| <a id="req-41">41</a> | JWT verification       | RFC 9068       |   🟢   | [§2.1](https://www.rfc-editor.org/rfc/rfc9068.html#section-2.1) Support RS256 for JWT signature verification.                                                                                                                                                                                                                  | —                                                                                                                                  | —                                                |
| <a id="req-42">42</a> | JWT verification       | RFC 9068, OIDC |   🟢   | [§4](https://www.rfc-editor.org/rfc/rfc9068.html#section-4), [§3.1.3.7](https://openid.net/specs/openid-connect-core-1_0.html#IDTokenValidation) Require and validate `exp` on ID and access tokens at redemption and permit expired ID tokens after redemption                                                                | [jwt:81](./test/jwt.test.ts#L81), [session:164](./test/session.test.ts#L164)                                                       | —                                                |
| <a id="req-43">43</a> | JWT verification       | OIDC           |   🟢   | [§3.1.3.7](https://openid.net/specs/openid-connect-core-1_0.html#IDTokenValidation) Require the session ID token’s `iss` claim to match the configured issuer exactly and verify its signature with the issuer’s signing keys.                                                                                                 | [jwt:63](./test/jwt.test.ts#L63), [jwt:218](./test/jwt.test.ts#L218)                                                               | —                                                |
| <a id="req-44">44</a> | JWT verification       | RFC 9068, OIDC |   🟢   | [§2.2](https://www.rfc-editor.org/rfc/rfc9068.html#section-2.2), [§2](https://openid.net/specs/openid-connect-core-1_0.html#IDToken) Require a nonempty string subject on ID and access tokens                                                                                                                                 | —                                                                                                                                  | —                                                |
| <a id="req-45">45</a> | JWT verification       | RFC 9068, OIDC |   🟢   | [§2.2](https://www.rfc-editor.org/rfc/rfc9068.html#section-2.2), [§2](https://openid.net/specs/openid-connect-core-1_0.html#IDToken) Require the `iat` claim on ID and access tokens                                                                                                                                           | [jwt:110](./test/jwt.test.ts#L110)                                                                                                 | —                                                |
| <a id="req-46">46</a> | Login                  | RFC 6749, OIDC |   🟡   | [§3.1](https://www.rfc-editor.org/rfc/rfc6749.html#section-3.1), [§2.1](https://openid.net/specs/openid-connect-rpinitiated-1_0.html#OPMetadata) Preserve existing query parameters when constructing authorization and logout requests without duplicating OAuth parameters.                                                  | [sign-out:12](./test/sign-out.test.ts#L12)                                                                                         | —                                                |
| <a id="req-47">47</a> | Login                  | RFC 9110       |   🟢   | [§15.4.3](https://www.rfc-editor.org/rfc/rfc9110.html#section-15.4.3) Use HTTP 302 for login and logout redirects                                                                                                                                                                                                              | [login:41](./test/login.test.ts#L41), [session:79](./test/session.test.ts#L79), [session:101](./test/session.test.ts#L101)         | —                                                |
| <a id="req-48">48</a> | Login                  | RFC 9111       |   🟢   | [§5.2.2.5](https://www.rfc-editor.org/rfc/rfc9111.html#section-5.2.2.5) Send `Cache-Control: no-store` on login and authorization callback redirects                                                                                                                                                                           | —                                                                                                                                  | —                                                |
| <a id="req-49">49</a> | Login                  | RFC 9700       |   🟢   | [§2.1.1](https://www.rfc-editor.org/rfc/rfc9700.html#section-2.1.1) Require PKCE with `S256` for all authorization code flows.                                                                                                                                                                                                 | [login:82](./test/login.test.ts#L82)                                                                                               | —                                                |
| <a id="req-50">50</a> | Login                  | RFC 9700       |   🟢   | [§2.1.1](https://www.rfc-editor.org/rfc/rfc9700.html#section-2.1.1), [§4.7.1](https://www.rfc-editor.org/rfc/rfc9700.html#section-4.7.1) Generate independent, unpredictable state and nonce values                                                                                                                            | —                                                                                                                                  | —                                                |
| <a id="req-51">51</a> | Login                  | RFC 9700       |   🟢   | [§4.11.1](https://www.rfc-editor.org/rfc/rfc9700.html#section-4.11.1) Redirect after authentication only to a same-origin application path, defaulting to `/` for invalid destinations.                                                                                                                                        | —                                                                                                                                  | —                                                |
| <a id="req-52">52</a> | Login                  | OIDC           |   🟢   | [§3.1.2.1](https://openid.net/specs/openid-connect-core-1_0.html#AuthRequest) Use the authorization code flow with the registered client ID and callback URI.                                                                                                                                                                  | [login:41](./test/login.test.ts#L41), [login:82](./test/login.test.ts#L82)                                                         | —                                                |
| <a id="req-53">53</a> | Login                  | OIDC           |   🟢   | [§3.1.2.1](https://openid.net/specs/openid-connect-core-1_0.html#AuthRequest), [§11](https://openid.net/specs/openid-connect-core-1_0.html#OfflineAccess) Request `openid` and `offline_access` by default                                                                                                                     | —                                                                                                                                  | —                                                |
| <a id="req-54">54</a> | Login                  | Visage         |   🟢   | Support up to 16 concurrent login attempts per browser.                                                                                                                                                                                                                                                                        | —                                                                                                                                  | —                                                |
| <a id="req-55">55</a> | Login                  | Visage         |   🟢   | Preserve the original request URI in `rd` when redirecting to login.                                                                                                                                                                                                                                                           | [session:79](./test/session.test.ts#L79)                                                                                           | —                                                |
| <a id="req-56">56</a> | Logout                 | OIDC           |   🟢   | [§2](https://openid.net/specs/openid-connect-rpinitiated-1_0.html#RPLogout) Supply the session’s ID token as `id_token_hint` during RP-Initiated Logout, even when expired.                                                                                                                                                    | [sign-out:12](./test/sign-out.test.ts#L12)                                                                                         | —                                                |
| <a id="req-57">57</a> | Logout                 | OIDC           |   🟢   | [§3](https://openid.net/specs/openid-connect-rpinitiated-1_0.html#RedirectionAfterLogout) Include a configured `post_logout_redirect_uri`                                                                                                                                                                                      | [sign-out:12](./test/sign-out.test.ts#L12)                                                                                         | —                                                |
| <a id="req-58">58</a> | Logout                 | OIDC           |   🟢   | [§2.1](https://openid.net/specs/openid-connect-rpinitiated-1_0.html#OPMetadata) Use the configured end-session endpoint or discover it from issuer metadata                                                                                                                                                                    | —                                                                                                                                  | —                                                |
| <a id="req-59">59</a> | Logout                 | OIDC           |   🟢   | [§2](https://openid.net/specs/openid-connect-rpinitiated-1_0.html#RPLogout) Clear the local session cookie and request credentials on logout                                                                                                                                                                                   | —                                                                                                                                  | [exchange:209](./test-e2e/exchange.test.ts#L209) |
| <a id="req-60">60</a> | OAuth token requests   | RFC 6749       |   🟢   | [§3.2](https://www.rfc-editor.org/rfc/rfc6749.html#section-3.2), [§4.1.3](https://www.rfc-editor.org/rfc/rfc6749.html#section-4.1.3) Submit OAuth token requests using HTTP POST with `application/x-www-form-urlencoded` encoding.                                                                                            | [oauth:12](./test/oauth.test.ts#L12)                                                                                               | —                                                |
| <a id="req-61">61</a> | OAuth token requests   | RFC 6749       |   🟢   | [§5.1](https://www.rfc-editor.org/rfc/rfc6749.html#section-5.1) Accept only HTTP 200 responses for successful OAuth token requests.                                                                                                                                                                                            | —                                                                                                                                  | —                                                |
| <a id="req-62">62</a> | Public API             | Visage         |   🟢   | Expose `/session/login`, `/session/callback`, and `/session/logout` for login, authorization callback, and logout respectively.                                                                                                                                                                                                | —                                                                                                                                  | [exchange:209](./test-e2e/exchange.test.ts#L209) |
| <a id="req-63">63</a> | Public API             | Visage         |   🟢   | Load available session credentials into `ctx.credential` independently of authentication enforcement and continue the middleware chain                                                                                                                                                                                         | [session:40](./test/session.test.ts#L40)                                                                                           | —                                                |
| <a id="req-64">64</a> | Public API             | Visage         |   🟢   | Expose authenticated ID token claims through declared `$visage_claim_<name>` variables, joining array values with commas.                                                                                                                                                                                                      | [index:34](./test/index.test.ts#L34)                                                                                               | [exchange:169](./test-e2e/exchange.test.ts#L169) |
| <a id="req-65">65</a> | Public API             | Visage         |   🟢   | Set `$visage_authorization` to `Bearer <token>` using the ID token when `$visage_forward` is `id` or the access token when it is `access`                                                                                                                                                                                      | [index:21](./test/index.test.ts#L21), [index:66](./test/index.test.ts#L66), [index:81](./test/index.test.ts#L81)                   | —                                                |
| <a id="req-66">66</a> | Public API             | Visage         |   🟢   | For `js_access visage`, skip session loading and authentication when `$visage_session` is `off` and skip token exchange when `$visage_exchange` is `off`                                                                                                                                                                       | [index:8](./test/index.test.ts#L8)                                                                                                 | —                                                |
| <a id="req-67">67</a> | Session authentication | Visage         |   🟡   | Clear invalid, expired, malformed, or incomplete request credentials when authentication cannot be established                                                                                                                                                                                                                 | [session:58](./test/session.test.ts#L58)                                                                                           | —                                                |
| <a id="req-68">68</a> | Session authentication | Visage         |   🟢   | Preserve valid session credentials when authorization is denied                                                                                                                                                                                                                                                                | [exchange:126](./test/exchange.test.ts#L126)                                                                                       | —                                                |
| <a id="req-69">69</a> | Session authentication | Visage         |   🟢   | Redirect unauthenticated GET and HEAD document navigations identified by Fetch Metadata headers to login                                                                                                                                                                                                                       | [session:79](./test/session.test.ts#L79), [session:101](./test/session.test.ts#L101)                                               | —                                                |
| <a id="req-70">70</a> | Session refresh        | RFC 6749       |   🟢   | [§6](https://www.rfc-editor.org/rfc/rfc6749.html#section-6) Refresh access tokens using the OAuth refresh token grant.                                                                                                                                                                                                         | —                                                                                                                                  | —                                                |
| <a id="req-71">71</a> | Session refresh        | RFC 6749       |   🟢   | [§6](https://www.rfc-editor.org/rfc/rfc6749.html#section-6) Replace the current refresh token when the authorization server issues a replacement, otherwise retain it.                                                                                                                                                         | [session:180](./test/session.test.ts#L180), [session:216](./test/session.test.ts#L216)                                             | —                                                |
| <a id="req-72">72</a> | Session refresh        | RFC 6749       |   🟢   | [§5.2](https://www.rfc-editor.org/rfc/rfc6749.html#section-5.2) Treat `invalid_grant` during session refresh as a rejected refresh token.                                                                                                                                                                                      | [session:284](./test/session.test.ts#L284)                                                                                         | —                                                |
| <a id="req-73">73</a> | Session refresh        | OIDC           |   🟢   | [§12.2](https://openid.net/specs/openid-connect-core-1_0.html#RefreshTokenResponse) Require an access token and accept an optional ID token on successful session refresh.                                                                                                                                                     | [session:180](./test/session.test.ts#L180), [session:216](./test/session.test.ts#L216)                                             | —                                                |
| <a id="req-74">74</a> | Session refresh        | OIDC           |   🟢   | [§12.2](https://openid.net/specs/openid-connect-core-1_0.html#RefreshTokenResponse) Validate the refreshed ID token against the original subject                                                                                                                                                                               | [session:254](./test/session.test.ts#L254)                                                                                         | —                                                |
| <a id="req-75">75</a> | Session refresh        | OIDC           |   🔴   | [§12.2](https://openid.net/specs/openid-connect-core-1_0.html#RefreshTokenResponse) Check the original nonce when a refreshed ID token contains a nonce                                                                                                                                                                        | —                                                                                                                                  | —                                                |
| <a id="req-76">76</a> | Session refresh        | Visage         |   🟢   | If the session has a refresh token, attempt refresh when the access token has expired or expires within 30 seconds.                                                                                                                                                                                                            | [session:180](./test/session.test.ts#L180), [session:343](./test/session.test.ts#L343), [session:375](./test/session.test.ts#L375) | —                                                |
| <a id="req-77">77</a> | Token exchange         | RFC 8693       |   🟢   | [§2.1](https://www.rfc-editor.org/rfc/rfc8693.html#section-2.1), [§3](https://www.rfc-editor.org/rfc/rfc8693.html#section-3) Use the OAuth token exchange grant at the authorization server’s token endpoint with the selected `subject_token` and registered identifiers for `subject_token_type` and `requested_token_type`. | [exchange:56](./test/exchange.test.ts#L56), [exchange:98](./test/exchange.test.ts#L98)                                             | —                                                |
| <a id="req-78">78</a> | Token exchange         | RFC 8693       |   🟡   | [§2.2.1](https://www.rfc-editor.org/rfc/rfc8693.html#section-2.2.1) Require `access_token` and `issued_token_type` in every successful exchange response, regardless of the issued token type.                                                                                                                                 | [exchange:56](./test/exchange.test.ts#L56)                                                                                         | —                                                |
| <a id="req-79">79</a> | Token exchange         | RFC 8693       |   🟢   | [§2.1](https://www.rfc-editor.org/rfc/rfc8693.html#section-2.1) Send configured exchange parameters and scopes to the token endpoint                                                                                                                                                                                           | [exchange:98](./test/exchange.test.ts#L98)                                                                                         | —                                                |
| <a id="req-80">80</a> | Token exchange         | Dex            |   🟢   | For Dex cross-client exchanges, forward a token whose audience consists of the application client ID and the peer client IDs specified by `audience:server:client_id:<client-id>` scopes.                                                                                                                                      | —                                                                                                                                  | [exchange:181](./test-e2e/exchange.test.ts#L181) |
| <a id="req-81">81</a> | Token exchange         | Visage         |   🟢   | Exchange the session token selected by `$visage_exchange` for the token type selected by `$visage_forward` and forward the issued token to the upstream.                                                                                                                                                                       | [exchange:56](./test/exchange.test.ts#L56), [exchange:98](./test/exchange.test.ts#L98)                                             | [exchange:181](./test-e2e/exchange.test.ts#L181) |
