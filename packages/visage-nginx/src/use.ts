import { active, attach, detach } from './trace/context.ts';
import { extract } from './trace/propagation.ts';
import type { Context, Middleware } from './types.ts';

function commit(ctx: Context) {
  const vars = ctx.variables as NginxVariables;
  function put(key: string, value: string | undefined) {
    if (key in vars) vars[key] = value ?? '';
  }

  for (const [name, value] of Object.entries(ctx.claims ?? {})) {
    put(`visage_claim_${name}`, String(value));
  }

  const { credential: { access_token, id_token } = {} } = ctx;
  const forward = ctx.variables.visage_forward;
  put(
    'visage_authorization',
    forward === 'id' && id_token
      ? `Bearer ${id_token}`
      : forward === 'access' && access_token
        ? `Bearer ${access_token}`
        : '',
  );
}

export function use(...middleware: Middleware[]) {
  return async (request: NginxHTTPRequest) => {
    const ctx: Context = request;
    const next = middleware.reduceRight<() => Promise<void>>(
      (next, step) => () => step(ctx, next),
      async () => commit(ctx),
    );
    const previous = attach(extract(active(), request));
    try {
      await next();
    } catch (e) {
      ctx.error(String(e));
      return ctx.return(502);
    } finally {
      detach(previous);
    }
  };
}
