import assert from 'node:assert/strict';
import fs from 'node:fs';
import { describe, test } from 'node:test';

import { postToken, type TokenRequest } from '../src/oauth.ts';

describe('postToken', () => {
  /**
   * @see [Requirement 60](../README.md#req-60)
   * @see [Requirement 12](../README.md#req-12)
   */
  test('form-encodes the code and public client ID without client authentication', async (t) => {
    const client_id = 'https://example.test:9000?public=true';
    const params = {
      grant_type: 'authorization_code',
      code: 'a+b',
      code_verifier: 'v'.repeat(43),
      redirect_uri: 'https://example.test:9000/session/callback',
    } satisfies TokenRequest;

    const fetch = t.mock.fn((_url: string, _options: NgxFetchOptions) => ({
      status: 200,
      json: () => ({ access_token: 'access' }),
    }));
    Object.assign(globalThis, { ngx: { fetch } });
    t.after(() => Reflect.deleteProperty(globalThis, 'ngx'));

    await postToken(client_id, undefined, 'https://issuer/token', params);

    const [, request] = fetch.mock.calls[0].arguments;
    assert.equal(
      request.body,
      new URLSearchParams({ ...params, client_id }).toString(),
    );
    const headers = Object.keys(request.headers ?? {});
    assert.ok(!headers.some((name) => name.toLowerCase() === 'authorization'));
  });

  /** @see [Requirement 12](../README.md#req-12) */
  test('includes a confidential client secret', async (t) => {
    const id = 'a:b';
    const secret = ' p:q ';
    t.mock.method(fs, 'readFileSync', () => secret);

    const fetch = t.mock.fn((_url: string, _options: NgxFetchOptions) => ({
      status: 200,
      json: () => ({ access_token: 'access' }),
    }));
    Object.assign(globalThis, {
      ngx: { fetch, shared: { client_secrets: new Map() } },
    });
    t.after(() => Reflect.deleteProperty(globalThis, 'ngx'));

    await postToken(id, '/file', 'https://issuer/token', {
      grant_type: 'refresh_token',
      refresh_token: 'refresh',
    });

    const [, request] = fetch.mock.calls[0].arguments;
    const credentials = `${encodeURIComponent(id)}:${encodeURIComponent(secret)}`;
    assert.partialDeepStrictEqual(request.headers, {
      Authorization: 'Basic ' + Buffer.from(credentials).toString('base64'),
    });
  });
});
