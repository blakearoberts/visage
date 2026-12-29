import assert from 'node:assert/strict';
import fs from 'node:fs';
import { describe, test } from 'node:test';

import { postToken } from '../src/oauth.ts';

describe('postToken', () => {
  const endpoint = 'https://issuer/token';

  /**
   * @see [Requirement 60](../README.md#req-60)
   * @see [Requirement 12](../README.md#req-12)
   */
  test('form-encodes the code and public client ID without client authentication', async (t) => {
    const id = 'https://example.test:9000?public=true';
    const code = 'a+b';

    const fetch = t.mock.fn((_url: string, _options: NgxFetchOptions) => ({
      status: 200,
      json: () => ({ access_token: 'access' }),
    }));
    Object.assign(globalThis, { ngx: { fetch } });
    t.after(() => Reflect.deleteProperty(globalThis, 'ngx'));

    await postToken({ id }, endpoint, { code });

    const [, request] = fetch.mock.calls[0].arguments;
    assert.equal(
      request.body,
      `code=${encodeURIComponent(code)}&client_id=${encodeURIComponent(id)}`,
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

    await postToken({ id, secretFile: '/file' }, endpoint, {});

    const [, request] = fetch.mock.calls[0].arguments;
    const credentials = `${encodeURIComponent(id)}:${encodeURIComponent(secret)}`;
    assert.partialDeepStrictEqual(request.headers, {
      Authorization: 'Basic ' + Buffer.from(credentials).toString('base64'),
    });
  });
});
