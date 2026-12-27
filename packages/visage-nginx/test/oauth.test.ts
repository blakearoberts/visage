import assert from 'node:assert/strict';
import fs from 'node:fs';
import { describe, test } from 'node:test';

import { postToken } from '../src/oauth.ts';

describe('postToken', () => {
  const endpoint = 'https://issuer/token';

  test('encodes request body parameters', async (t) => {
    const id = 'https://example.test:9000?public=true';
    const code = 'a+b';

    const fetch = t.mock.fn((_url: string, _options: NgxFetchOptions) => ({
      status: 200,
      json: () => ({}),
    }));
    Object.assign(globalThis, { ngx: { fetch } });
    t.after(() => Reflect.deleteProperty(globalThis, 'ngx'));

    await postToken({ id }, endpoint, { code });

    const [, request] = fetch.mock.calls[0].arguments;
    assert.equal(
      request.body,
      `code=${encodeURIComponent(code)}&client_id=${encodeURIComponent(id)}`,
    );
  });

  test('includes a public client ID without credentials', async (t) => {
    const fetch = t.mock.fn((_url: string, _options: NgxFetchOptions) => ({
      status: 200,
      json: () => ({}),
    }));
    Object.assign(globalThis, { ngx: { fetch } });
    t.after(() => Reflect.deleteProperty(globalThis, 'ngx'));

    await postToken({ id: 'id' }, endpoint, {});

    const [, request] = fetch.mock.calls[0].arguments;
    const body = new URLSearchParams(request.body);
    assert.equal(body.get('client_id'), 'id');
    assert.equal(body.has('client_secret'), false);
    const headers = Object.keys(request.headers ?? {});
    assert.ok(!headers.some((name) => name.toLowerCase() === 'authorization'));
  });

  test('includes a confidential client secret', async (t) => {
    const id = 'a:b';
    const secret = ' p:q ';
    t.mock.method(fs, 'readFileSync', () => secret);

    const fetch = t.mock.fn((_url: string, _options: NgxFetchOptions) => ({
      status: 200,
      json: () => ({}),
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
