import { clearCookie, readCookie } from './cookie.ts';
import { type Claims, verify } from './jwt.ts';
import { type Credential, postToken } from './oauth.ts';
import { getIdentityProvider } from './oidc.ts';
import type { Context } from './types.ts';

type Session = { claims: Claims; refreshed: boolean; credential: Credential };

async function refresh(ctx: Context): Promise<Session | undefined> {
  if (!ctx.credential?.id_token) throw new Error('Missing ID token');

  const { session_issuer, session_client_id } = ctx.variables;
  if (!session_issuer || !session_client_id) {
    throw new Error('Missing session issuer or client ID');
  }

  const provider = await getIdentityProvider(session_issuer, ctx.variables);
  const response = await postToken(
    {
      id: session_client_id,
      secretFile: ctx.variables.session_client_secret_file,
    },
    provider.token_endpoint,
    {
      grant_type: 'refresh_token',
      refresh_token: ctx.credential.refresh_token,
    },
  );
  if (response.status !== 200 || !response.credential) return;

  const credential = {
    ...response.credential,
    id_token: response.credential.id_token ?? ctx.credential.id_token,
    refresh_token:
      response.credential.refresh_token ?? ctx.credential.refresh_token,
  };

  const expected = { iss: session_issuer, aud: session_client_id };
  await verify(credential.access_token, provider.jwks_uri, expected);

  const previous: Claims = JSON.parse(
    Buffer.from(ctx.credential.id_token.split('.')[1], 'base64url').toString(),
  );
  if (response.credential.id_token === undefined) {
    return { claims: previous, credential, refreshed: true };
  }

  const claims = await verify(
    response.credential.id_token,
    provider.jwks_uri,
    expected,
  );
  if (claims.sub !== previous.sub) {
    throw new Error('Session subject changed during refresh');
  }

  return { claims, credential, refreshed: true };
}

export async function getSession(ctx: Context): Promise<Session | undefined> {
  if (
    !ctx.credential ||
    !ctx.credential.id_token ||
    !ctx.credential.access_token
  ) {
    return;
  }

  const exp = JSON.parse(
    Buffer.from(
      ctx.credential.access_token.split('.')[1],
      'base64url',
    ).toString(),
  ).exp;
  const now = Date.now() / 1000;
  if (ctx.credential.refresh_token && exp - 30 <= now) return refresh(ctx);
  if (exp <= now) return;

  return {
    claims:
      ctx.claims ??
      JSON.parse(
        Buffer.from(
          ctx.credential.id_token.split('.')[1],
          'base64url',
        ).toString(),
      ),
    credential: ctx.credential,
    refreshed: false,
  };
}

export async function session(ctx: Context, next: () => Promise<void>) {
  const { session_cookie_name: name } = ctx.variables;
  if (!name) throw new Error('Missing session cookie name');
  ctx.credential = await readCookie<Credential>(ctx, name);
  if (!ctx.credential) clearCookie(ctx, name);
  return next();
}
