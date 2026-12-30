import querystring from 'querystring';

import { authentication } from './authentication.ts';
import { clearCookie } from './cookie.ts';
import { getIdentityProvider } from './oidc.ts';
import type { Context } from './types.ts';

export async function sign_out(ctx: Context, next: () => Promise<void>) {
  const { credential } = ctx;
  const { session_cookie_name, session_issuer } = ctx.variables;
  if (!session_cookie_name) throw new Error('Missing session cookie name');
  if (ctx.credential) clearCookie(ctx, session_cookie_name);
  ctx.credential = undefined;
  if (!credential?.id_token) return authentication(ctx, next);

  if (!session_issuer) throw new Error('Missing session issuer');
  const endpoint =
    ctx.variables.end_session_endpoint ??
    (await getIdentityProvider(session_issuer, ctx.variables))
      .end_session_endpoint;
  if (!endpoint) return ctx.return(302, '/');

  const { post_logout_redirect_uri } = ctx.variables;
  return ctx.return(
    302,
    endpoint +
      (endpoint.includes('?') ? '&' : '?') +
      querystring.stringify({
        id_token_hint: credential.id_token,
        ...(post_logout_redirect_uri && { post_logout_redirect_uri }),
      }),
  );
}
