import { authentication } from './authentication.ts';
import { exchange } from './exchange.ts';
import { callback, login } from './login.ts';
import { session } from './session.ts';
import { sign_out } from './sign-out.ts';
import { use } from './use.ts';

export type { Credential } from './oauth.ts';
export { secretFromFile } from './secret.ts';
export type { Context, Middleware } from './types.ts';
export { authentication, exchange, session, sign_out, use };

export default Object.assign(
  function js_access(request: NginxHTTPRequest) {
    const { visage_session, visage_exchange } = request.variables;
    const middleware = [];
    if (visage_session !== 'off') middleware.push(session, authentication);
    if (visage_exchange !== 'off') middleware.push(exchange);
    return use(...middleware)(request);
  },
  {
    login: use(login),
    callback: use(callback),
    session: use(session, authentication),
    exchange: use(session, authentication, exchange),
    sign_out: use(session, sign_out),
  },
);
