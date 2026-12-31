import querystring from 'querystring';

import { secretFromFile } from './secret.ts';

export type TokenRequest = {
  readonly [param: string]: string | readonly string[] | undefined;
  readonly resource?: string | string[];
} & (
  | {
      readonly grant_type: 'authorization_code';
      readonly code: string;
      readonly code_verifier: string;
      readonly redirect_uri: string;
    }
  | {
      readonly grant_type: 'refresh_token';
      readonly refresh_token: string;
      readonly scope?: string;
    }
  | {
      readonly grant_type: 'urn:ietf:params:oauth:grant-type:token-exchange';
      readonly subject_token: string;
      readonly subject_token_type: string;
      readonly actor_token?: string;
      readonly actor_token_type?: string;
      readonly audience?: string | string[];
      readonly requested_token_type?: string;
      readonly scope?: string;
    }
);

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
  client_id: string,
  secretFile: string | undefined,
  endpoint: string,
  params: TokenRequest,
): Promise<{ status: number; credential?: Credential; error?: string }> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/x-www-form-urlencoded',
  };
  if (secretFile) {
    const secret = secretFromFile(secretFile, ngx.shared.client_secrets);
    const credentials = `${encodeURIComponent(client_id)}:${encodeURIComponent(secret)}`;
    headers.Authorization =
      'Basic ' + Buffer.from(credentials).toString('base64');
  }
  const response = await ngx.fetch(endpoint, {
    method: 'POST',
    headers,
    body: querystring.stringify({
      ...params,
      ...(!secretFile && { client_id }),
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
