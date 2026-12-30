import querystring from 'querystring';

import { postToken } from './oauth.ts';
import { getIdentityProvider } from './oidc.ts';
import type { Context } from './types.ts';

export async function exchange(ctx: Context, next: () => Promise<void>) {
  if (!ctx.credential) return ctx.return(403);

  const { variables } = ctx;
  const clientId = variables.session_client_id;
  const forward = variables.visage_forward;
  const subject =
    variables.visage_exchange === 'id'
      ? ctx.credential?.id_token
      : variables.visage_exchange === 'access'
        ? ctx.credential?.access_token
        : undefined;
  const endpoint =
    variables.exchange_endpoint ??
    (variables.session_issuer &&
      (await getIdentityProvider(variables.session_issuer, variables))
        .token_endpoint);
  if (!clientId || !subject || !endpoint) {
    throw new Error('Missing token exchange configuration');
  }

  const requested = `urn:ietf:params:oauth:token-type:${variables.visage_forward}_token`;
  const response = await postToken(
    { id: clientId, secretFile: variables.session_client_secret_file },
    endpoint,
    {
      ...querystring.parse(variables.exchange_params ?? ''),
      grant_type: 'urn:ietf:params:oauth:grant-type:token-exchange',
      requested_token_type: requested,
      ...(variables.exchange_scope && { scope: variables.exchange_scope }),
      subject_token: subject,
      subject_token_type: `urn:ietf:params:oauth:token-type:${variables.visage_exchange}_token`,
    },
  );
  if (response.status >= 500) {
    return ctx.return(502);
  }
  if (response.status >= 400 || !response.credential) {
    return ctx.return(403);
  }
  if (response.credential.issued_token_type !== requested) {
    return ctx.return(502);
  }

  ctx.credential = {
    ...ctx.credential,
    // exchange responses carry the id_token in access_token
    // https://www.rfc-editor.org/rfc/rfc8693.html#section-2.2.1
    [`${forward}_token`]: response.credential.access_token,
  };
  return next();
}
