import querystring from 'querystring';

import { secretFromFile } from './secret.ts';

interface Client {
  readonly id: string;
  readonly secretFile?: string;
}

export type Credential = {
  readonly access_token?: string;
  readonly id_token?: string;
  readonly issued_token_type?: string;
  readonly refresh_token?: string;
  readonly token_type?: string;
  readonly expires_in?: number;
  readonly scope?: string;
};

export async function postToken(
  client: Client,
  endpoint: string,
  params: Record<string, string | string[] | undefined>,
) {
  const { id, secretFile } = client;
  const headers: Record<string, string> = {
    'Content-Type': 'application/x-www-form-urlencoded',
  };
  if (secretFile) {
    const secret = secretFromFile(secretFile, ngx.shared.client_secrets);
    const credentials = `${encodeURIComponent(id)}:${encodeURIComponent(secret)}`;
    headers.Authorization =
      'Basic ' + Buffer.from(credentials).toString('base64');
  }
  const response = await ngx.fetch(endpoint, {
    method: 'POST',
    headers,
    body: querystring.stringify({
      ...params,
      ...(!secretFile && { client_id: id }),
    }),
  });
  if (response.status !== 200) return { status: response.status };
  const credential: Credential = await response.json();
  return { status: response.status, credential };
}
