import type { Context } from './types.ts';

type IdentityProvider = {
  issuer: string;
  authorization_endpoint: string;
  token_endpoint: string;
  jwks_uri: string;
  end_session_endpoint?: string;
};

function isIdentityProvider(
  obj: Partial<Record<keyof IdentityProvider, unknown>>,
  issuer: string,
): obj is IdentityProvider {
  const scheme = issuer.match(/^https?:\/\//)?.[0];
  return (
    !!scheme &&
    obj?.issuer === issuer &&
    typeof obj.authorization_endpoint === 'string' &&
    obj.authorization_endpoint.startsWith(scheme) &&
    typeof obj.token_endpoint === 'string' &&
    obj.token_endpoint.startsWith(scheme) &&
    typeof obj.jwks_uri === 'string' &&
    obj.jwks_uri.startsWith(scheme) &&
    (obj.end_session_endpoint === undefined ||
      (typeof obj.end_session_endpoint === 'string' &&
        obj.end_session_endpoint.startsWith(scheme)))
  );
}

export async function getIdentityProvider(
  ctx: Context,
): Promise<IdentityProvider> {
  const {
    session_issuer: issuer,
    session_authorization_endpoint: authorization_endpoint,
    session_token_endpoint: token_endpoint,
    session_jwks_uri: jwks_uri,
    end_session_endpoint,
  } = ctx.variables;
  if (!issuer) throw new Error('Missing session issuer');

  if (authorization_endpoint && token_endpoint && jwks_uri) {
    return {
      issuer,
      authorization_endpoint,
      token_endpoint,
      jwks_uri,
      end_session_endpoint,
    };
  }

  const cached = ngx.shared.oidc_providers.get(issuer);
  if (typeof cached === 'string') return JSON.parse(cached);

  const disc = issuer.replace(/\/$/, '') + '/.well-known/openid-configuration';
  const response = await ngx.fetch(disc);
  if (response.status !== 200) throw new Error('OIDC discovery failed');

  const provider = await response.json();
  if (!isIdentityProvider(provider, issuer)) {
    throw new Error('Invalid OIDC provider metadata');
  }
  ngx.shared.oidc_providers.set(
    issuer,
    JSON.stringify(provider, [
      'issuer',
      'authorization_endpoint',
      'token_endpoint',
      'jwks_uri',
      'end_session_endpoint',
    ]),
  );
  return provider;
}
