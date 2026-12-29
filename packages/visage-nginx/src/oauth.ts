import querystring from 'querystring';

import { secretFromFile } from './secret.ts';

export type Credential = {
  readonly access_token: string;
  readonly id_token?: string;
  readonly issued_token_type?: string;
  readonly refresh_token?: string;
  readonly token_type?: string;
  readonly expires_in?: number;
  readonly scope?: string;
};

function isCredential(obj: object): obj is Credential {
  return 'access_token' in obj;
}

export async function postToken(
  client: { readonly id: string; readonly secretFile?: string },
  endpoint: string,
  params: { readonly [key: string]: string | readonly string[] | undefined },
): Promise<{ status: number; credential?: Credential; error?: string }> {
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

  if (response.status !== 200) {
    const body = await response.json();
    return {
      status: response.status,
      error: 'error' in body ? String(body.error) : undefined,
    };
  }

  const credential = await response.json();
  if (!isCredential(credential)) {
    throw new Error('Invalid token response');
  }
  return { status: response.status, credential };
}
