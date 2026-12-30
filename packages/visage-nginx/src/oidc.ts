type IdentityProvider = {
  issuer: string;
  authorization_endpoint: string;
  token_endpoint: string;
  jwks_uri: string;
  end_session_endpoint?: string;
};

export async function getIdentityProvider(
  origin: string,
  variables?: Readonly<NginxVariables>,
): Promise<IdentityProvider> {
  if (
    variables?.session_authorization_endpoint &&
    variables.session_token_endpoint &&
    variables.session_jwks_uri
  ) {
    return {
      issuer: origin,
      authorization_endpoint: variables.session_authorization_endpoint,
      token_endpoint: variables.session_token_endpoint,
      jwks_uri: variables.session_jwks_uri,
      end_session_endpoint: variables.end_session_endpoint,
    };
  }
  const cached = ngx.shared.oidc_providers.get(origin);
  if (typeof cached === 'string') return JSON.parse(cached);

  const scheme = origin.match(/^https?:\/\//)?.[0];
  if (!scheme) throw new Error('Invalid OIDC issuer');
  const response = await ngx.fetch(
    origin.replace(/\/$/, '') + '/.well-known/openid-configuration',
  );
  if (response.status !== 200) throw new Error('OIDC discovery failed');

  const metadata = (await response.json()) as IdentityProvider;
  if (metadata.issuer !== origin) {
    throw new Error('Invalid OIDC issuer metadata');
  }

  const ensure = (url: string) => {
    if (url?.startsWith(scheme)) return url;
    throw new Error('Invalid OIDC provider metadata');
  };
  const provider = {
    issuer: ensure(metadata.issuer),
    authorization_endpoint: ensure(metadata.authorization_endpoint),
    token_endpoint: ensure(metadata.token_endpoint),
    jwks_uri: ensure(metadata.jwks_uri),
    end_session_endpoint:
      metadata.end_session_endpoint && ensure(metadata.end_session_endpoint),
  };
  ngx.shared.oidc_providers.set(origin, JSON.stringify(provider));
  return provider;
}
