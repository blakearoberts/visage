import { writeCookie } from './cookie.ts';
import { getSession } from './session.ts';
import type { Context } from './types.ts';

export async function authentication(ctx: Context, next: () => Promise<void>) {
  const session = await getSession(ctx);
  if (!session) {
    ctx.credential = undefined;

    const { request_method, request_uri = '/' } = ctx.variables;
    if (
      (request_method === 'GET' || request_method === 'HEAD') &&
      ctx.variables.http_sec_fetch_mode === 'navigate' &&
      ctx.variables.http_sec_fetch_dest === 'document'
    ) {
      const login = '/session/login?rd=' + encodeURIComponent(request_uri);
      return ctx.return(302, login);
    }
    return ctx.return(401);
  }

  if (session.refreshed) {
    const { session_cookie_name } = ctx.variables;
    if (!session_cookie_name) throw new Error('Missing session cookie name');
    await writeCookie(ctx, session_cookie_name, session.credential);
  }
  ctx.credential = session.credential;
  ctx.claims = session.claims;
  return next();
}
