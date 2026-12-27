import querystring from 'querystring';

import { postToken } from './oauth.ts';
import type { Context } from './types.ts';

export async function exchange(ctx: Context, next: () => Promise<void>) {
  const { credential = {}, variables } = ctx;
  const clientId = variables.session_client_id;
  const subject =
    variables.visage_exchange === 'id'
      ? credential.id_token
      : variables.visage_exchange === 'access'
        ? credential.access_token
        : undefined;
  if (!clientId || !subject || !variables.exchange_endpoint) {
    throw new Error('Missing token exchange configuration');
  }

  const { credential: issued, status } = await postToken(
    { id: clientId, secretFile: variables.session_client_secret_file },
    variables.exchange_endpoint,
    {
      ...querystring.parse(variables.exchange_params ?? ''),
      grant_type: 'urn:ietf:params:oauth:grant-type:token-exchange',
      requested_token_type: `urn:ietf:params:oauth:token-type:${variables.visage_forward}_token`,
      ...(variables.exchange_scope && { scope: variables.exchange_scope }),
      subject_token: subject,
      subject_token_type: `urn:ietf:params:oauth:token-type:${variables.visage_exchange}_token`,
    },
  );
  if (issued === undefined) return ctx.return(status ?? 500);
  if (
    issued.issued_token_type === 'urn:ietf:params:oauth:token-type:id_token'
  ) {
    // exchange responses carry the id_token in access_token
    // https://www.rfc-editor.org/rfc/rfc8693.html#section-2.2.1
    const { access_token, ...rest } = issued;
    ctx.credential = { ...rest, id_token: access_token };
  } else {
    ctx.credential = issued;
  }
  return next();
}
