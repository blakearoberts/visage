import querystring from 'querystring';

import { clearCookie, readCookie, writeCookie } from './cookie.ts';
import { verify } from './jwt.ts';
import { postToken } from './oauth.ts';
import { getIdentityProvider } from './oidc.ts';
import type { Context } from './types.ts';

type Login = {
  nonce: string;
  verifier: string;
  redirect_uri: string;
  redirect: string;
};

function random() {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return Buffer.from(bytes).toString('base64url');
}

export async function login(ctx: Context, _: () => Promise<void>) {
  const { scheme, http_host, session_cookie_name, session_client_id } =
    ctx.variables;
  if (!session_cookie_name) throw new Error('Missing cookie name');
  if (!session_client_id) throw new Error('Missing client ID');
  const { authorization_endpoint } = await getIdentityProvider(ctx);

  const state = random();
  const nonce = random();
  const verifier = random();
  const challenge = await crypto.subtle.digest(
    'SHA-256',
    Buffer.from(verifier),
  );
  const redirect_uri =
    ctx.variables.session_redirect_uri ??
    scheme + '://' + http_host + '/session/callback';
  const { rd } = ctx.args;
  const redirect =
    typeof rd === 'string' &&
    /^\/(?!\/)/.test(rd) &&
    !/[\\\x00-\x1f\x7f]/.test(rd)
      ? rd
      : '/';
  const prefix = session_cookie_name + '_csrf_';
  const pending = (ctx.headersIn.Cookie ?? '')
    .split(/;\s*/)
    .map((pair) => pair.split('=')[0])
    .filter(
      (name) =>
        name.startsWith(prefix) &&
        /^[\w-]{43}$/.test(name.slice(prefix.length)),
    );
  for (const name of pending.slice(0, -15)) clearCookie(ctx, name);
  const pendingLogin: Login = { nonce, verifier, redirect_uri, redirect };
  await writeCookie(ctx, prefix + state, pendingLogin, 600);
  ctx.headersOut['Cache-Control'] = 'no-store';
  return ctx.return(
    302,
    authorization_endpoint +
      (authorization_endpoint.includes('?') ? '&' : '?') +
      querystring.stringify({
        client_id: session_client_id,
        redirect_uri,
        response_type: 'code',
        scope: ctx.variables.session_scope ?? 'openid offline_access',
        state,
        nonce,
        code_challenge_method: 'S256',
        code_challenge: Buffer.from(challenge).toString('base64url'),
      }),
  );
}

export async function callback(ctx: Context, _: () => Promise<void>) {
  const { code, error, state } = ctx.args;
  if (typeof state !== 'string' || !/^[\w-]{43}$/.test(state)) {
    return ctx.return(400);
  }
  if (error === undefined) {
    if (typeof code !== 'string' || !/^[\x20-\x7e]+$/.test(code)) {
      return ctx.return(400);
    }
  } else if (
    code !== undefined ||
    typeof error !== 'string' ||
    !/^[\x20-\x21\x23-\x5b\x5d-\x7e]+$/.test(error)
  ) {
    return ctx.return(400);
  }
  const { session_cookie_name, session_client_id } = ctx.variables;
  if (!session_cookie_name) throw new Error('Missing cookie name');
  if (!session_client_id) throw new Error('Missing client ID');
  const name = session_cookie_name + '_csrf_' + state;
  const pending = await readCookie<Login>(ctx, name);
  if (!pending) return ctx.return(403);
  clearCookie(ctx, name);
  if (error === 'access_denied') return ctx.return(403);
  if (error === 'server_error' || error === 'temporarily_unavailable') {
    return ctx.return(502);
  }
  if (error !== undefined) return ctx.return(400);
  const { nonce, verifier, redirect_uri, redirect } = pending;
  const provider = await getIdentityProvider(ctx);
  const response = await postToken(
    session_client_id,
    ctx.variables.session_client_secret_file,
    provider.token_endpoint,
    {
      grant_type: 'authorization_code',
      code,
      redirect_uri,
      code_verifier: verifier,
    },
  );
  if (response.error === 'invalid_grant') return ctx.return(400);
  if (!response.credential?.id_token || !response.credential.access_token) {
    return ctx.return(502);
  }
  const expected = { iss: provider.issuer, aud: session_client_id };
  await verify(response.credential.id_token, provider.jwks_uri, {
    ...expected,
    nonce,
  });
  await verify(response.credential.access_token, provider.jwks_uri, expected);
  await writeCookie(ctx, session_cookie_name, response.credential);
  ctx.headersOut['Cache-Control'] = 'no-store';
  return ctx.return(302, redirect);
}
