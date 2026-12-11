# Endpoints

OAuth and OpenID Connect define the endpoints below. Clients can discover
supported endpoints through provider metadata.

## Discovery

Discovery endpoints are public endpoints at a provider which return JSON
documents containing information about what the IdP supports and their endpoint
locations.

| Specification                                                                | Root endpoint                           | Multi-tenant endpoint                            | Host                 |
| ---------------------------------------------------------------------------- | --------------------------------------- | ------------------------------------------------ | -------------------- |
| [RFC 8414](https://www.rfc-editor.org/info/rfc8414/)                         | /.well-known/oauth-authorization-server | /.well-known/oauth-authorization-server/{tenant} | Authorization server |
| [OIDC Discovery](https://openid.net/specs/openid-connect-discovery-1_0.html) | /.well-known/openid-configuration       | /{tenant}/.well-known/openid-configuration       | Identity provider    |
| [RFC 9728](https://www.rfc-editor.org/info/rfc9728/)                         | /.well-known/oauth-protected-resource   | /.well-known/oauth-protected-resource/{tenant}   | Resource server      |

## OAuth and OpenID Connect

| Endpoint              | Protocol | Consumer                         | Purpose                                             |
| --------------------- | -------- | -------------------------------- | --------------------------------------------------- |
| /authorize            | OAuth    | Client                           | Request authorization via browser                   |
| /device_authorization | OAuth    | Client                           | Obtain device code, user code, and verification URI |
| /introspect           | OAuth    | Resource server                  | Check token activity and retrieve metadata          |
| /keys                 | OAuth    | Resource server or relying party | Retrieve public keys to verify token signatures     |
| /par                  | OAuth    | Client                           | Obtain an authorization request URI                 |
| /revoke               | OAuth    | Client                           | Revoke a refresh or access token                    |
| /token                | OAuth    | Client                           | Exchange a grant for tokens                         |
| /logout               | OIDC     | Relying party                    | Request the provider end a session                  |
| /userinfo             | OIDC     | Relying party                    | Retrieve authenticated user claims                  |

### Note

- The operation paths in the table are common examples; providers advertise
  their endpoint URLs in metadata.
- OIDC is an extension to OAuth; OIDC shares all OAuth endpoints.
