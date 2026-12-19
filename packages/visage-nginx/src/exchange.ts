import fs from 'fs';
import querystring from 'querystring';

import type { Context, Credential } from './types.ts';

function clientSecretFromFile(path: string) {
  const cached = ngx.shared.client_secrets.get(path);
  if (cached !== undefined) return cached;
  const secret = fs.readFileSync(path, 'utf8');
  ngx.shared.client_secrets.set(path, secret);
  return secret;
}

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

  const headers: Record<string, string> = {
    'Content-Type': 'application/x-www-form-urlencoded',
  };
  if (variables.session_client_secret_file) {
    const secret = clientSecretFromFile(variables.session_client_secret_file);
    const credentials = `${encodeURIComponent(clientId)}:${encodeURIComponent(secret)}`;
    headers.Authorization =
      'Basic ' + Buffer.from(credentials).toString('base64');
  }
  const response = await ngx.fetch(variables.exchange_endpoint, {
    method: 'POST',
    headers,
    body: querystring.stringify({
      ...querystring.parse(variables.exchange_params ?? ''),
      ...(!variables.session_client_secret_file && { client_id: clientId }),
      grant_type: 'urn:ietf:params:oauth:grant-type:token-exchange',
      requested_token_type: `urn:ietf:params:oauth:token-type:${variables.visage_forward}_token`,
      ...(variables.exchange_scope && { scope: variables.exchange_scope }),
      subject_token: subject,
      subject_token_type: `urn:ietf:params:oauth:token-type:${variables.visage_exchange}_token`,
    }),
  });
  if (response.status !== 200) return ctx.return(response.status ?? 500);

  const issued: Credential = await response.json();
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
