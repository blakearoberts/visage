import type { Context } from './types.ts';

export async function sign_out(ctx: Context, next: () => Promise<void>) {
  const {
    end_session_endpoint,
    post_logout_redirect_uri,
    session_cookie_name,
  } = ctx.variables;

  const cookies = ctx.headersOut['Set-Cookie'];
  if (cookies && ctx.session?.cookie) {
    const prefix = session_cookie_name + '=';
    ctx.headersOut['Set-Cookie'] = cookies.filter(
      (cookie) => !cookie.startsWith(prefix),
    );
  }

  ctx.sign_out_redirect = !end_session_endpoint
    ? '/'
    : end_session_endpoint +
      (end_session_endpoint.includes('?') ? '&' : '?') +
      'id_token_hint={id_token}' +
      (post_logout_redirect_uri
        ? '&post_logout_redirect_uri=' +
          encodeURIComponent(post_logout_redirect_uri)
        : '');
  return next();
}
