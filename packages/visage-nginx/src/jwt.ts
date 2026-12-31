interface SigningKey {
  kid: string;
  kty: 'RSA';
  alg?: string;
  use?: string;
  n: string;
  e: string;
}

async function getJWKSSigningKey(
  issuer: string,
  uri: string,
  kid: string,
): Promise<CryptoKey> {
  const name = JSON.stringify([issuer, uri]);
  const cached = ngx.shared.oidc_providers.get(name);
  const keys: SigningKey[] =
    typeof cached === 'string' ? JSON.parse(cached) : [];
  let jwk = keys.find((key) => key.kid === kid);
  if (!jwk) {
    const response = await ngx.fetch(uri);
    if (response.status !== 200) throw new Error('Signing key lookup failed');
    const { keys: fetched } = (await response.json()) as { keys: SigningKey[] };
    const signing = fetched.filter(
      (key) =>
        key.kty === 'RSA' &&
        typeof key.kid === 'string' &&
        typeof key.n === 'string' &&
        typeof key.e === 'string' &&
        (key.use === undefined || key.use === 'sig') &&
        (key.alg === undefined || key.alg === 'RS256'),
    );
    jwk = signing.find((key) => key.kid === kid);
    if (!jwk) throw new Error('Missing signing key');
    ngx.shared.oidc_providers.set(name, JSON.stringify(signing), 300000);
  }
  return crypto.subtle.importKey(
    'jwk',
    jwk,
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' } as const,
    false,
    ['verify'],
  );
}

export type Claims = {
  [claim: string]: unknown;
  aud: string | string[];
  exp: number;
  iat: number;
  iss: string;
  sub: string;
  azp?: string;
  email?: string;
  groups?: string[];
  nbf?: number;
  nonce?: string;
  preferred_username?: string;
};

export async function verify(
  token: string,
  jwksUri: string,
  expected: {
    [claim: string]: string | string[];
    iss: string;
    aud: string | string[];
  },
): Promise<Claims> {
  const [header, payload, signature] = token.split('.');
  const { alg, kid } = JSON.parse(Buffer.from(header, 'base64url').toString());
  if (alg !== 'RS256' || typeof kid !== 'string') {
    throw new Error('Unsupported signing key');
  }

  const verified = await crypto.subtle.verify(
    { name: 'RSASSA-PKCS1-v1_5' } as const,
    await getJWKSSigningKey(expected.iss, jwksUri, kid),
    Buffer.from(signature, 'base64url'),
    Buffer.from(header + '.' + payload),
  );
  if (!verified) throw new Error('Invalid signature');

  const claims: Claims = JSON.parse(
    Buffer.from(payload, 'base64url').toString(),
  );
  for (const [name, value] of Object.entries(expected)) {
    if (name !== 'aud' && claims[name] !== value) {
      throw new Error('Invalid JWT claims');
    }
  }

  const audiences = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  const trusted = Array.isArray(expected.aud) ? expected.aud : [expected.aud];
  const now = Date.now() / 1000;
  if (
    audiences.length !== trusted.length ||
    !trusted.every((aud) => aud && audiences.includes(aud)) ||
    !audiences.every((aud) => trusted.includes(aud)) ||
    typeof claims.sub !== 'string' ||
    !claims.sub ||
    !Number.isFinite(claims.exp) ||
    claims.exp <= now ||
    !Number.isFinite(claims.iat) ||
    (claims.nbf !== undefined &&
      (!Number.isFinite(claims.nbf) || claims.nbf > now))
  ) {
    throw new Error('Invalid JWT claims');
  }
  return claims;
}
