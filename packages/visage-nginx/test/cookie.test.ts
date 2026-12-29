import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';

import { clearCookie, readCookie, writeCookie } from '../src/cookie.ts';
import type { Context } from '../src/types.ts';

describe('cookie', () => {
  const defaults: NginxVariables = {
    session_issuer: 'https://issuer',
    session_client_id: 'app',
  };

  before(() => {
    Object.assign(globalThis, {
      ngx: {
        shared: {
          client_secrets: { get: () => Buffer.alloc(32).toString('base64url') },
        },
      },
    });
  });

  after(() => {
    Reflect.deleteProperty(globalThis, 'ngx');
  });

  async function issue(data: object, age = 60) {
    const ctx = { variables: defaults, headersOut: {} } as Context;
    await writeCookie(ctx, 'sess', data, age);
    const cookies = ctx.headersOut['Set-Cookie'];
    assert.ok(cookies);
    return cookies[0].split(';', 1)[0].split('=')[1];
  }

  /** @see [Requirement 20](../README.md#req-20) */
  test('authenticates the encrypted cookie contents', async () => {
    const data = { token: 'private' };
    const value = await issue(data);
    const variables: NginxVariables = { ...defaults, cookie_sess: value };
    assert.deepEqual(await readCookie({ variables } as Context, 'sess'), data);

    const changed = (value[0] === 'a' ? 'b' : 'a') + value.slice(1);
    const tampered: NginxVariables = { ...defaults, cookie_sess: changed };
    assert.equal(
      await readCookie({ variables: tampered } as Context, 'sess'),
      undefined,
    );
  });

  /** @see [Requirement 25](../README.md#req-25) */
  test('binds the cookie to its issuer, client ID and name', async () => {
    const value = await issue({});
    const issuer: NginxVariables = {
      ...defaults,
      cookie_sess: value,
      session_issuer: 'https://other',
    };
    const client: NginxVariables = {
      ...defaults,
      cookie_sess: value,
      session_client_id: 'other',
    };
    const renamed: NginxVariables = { ...defaults, cookie_other: value };

    assert.equal(
      await readCookie({ variables: issuer } as Context, 'sess'),
      undefined,
    );
    assert.equal(
      await readCookie({ variables: client } as Context, 'sess'),
      undefined,
    );
    assert.equal(
      await readCookie({ variables: renamed } as Context, 'other'),
      undefined,
    );
  });

  /** @see [Requirement 20](../README.md#req-20) */
  test('rejects a cookie encrypted with a different secret', async (t) => {
    const cookie_sess = await issue({});
    t.mock.method(ngx.shared.client_secrets, 'get', () =>
      Buffer.alloc(32, 1).toString('base64url'),
    );

    const variables: NginxVariables = { ...defaults, cookie_sess };
    assert.equal(await readCookie({ variables } as Context, 'sess'), undefined);
  });

  /** @see [Requirement 18](../README.md#req-18) */
  test('rejects noncanonical base64url even when it decodes to a valid cookie', async () => {
    const value = await issue({});
    const invalid: NginxVariables = { ...defaults, cookie_sess: value + '!' };
    const padded: NginxVariables = { ...defaults, cookie_sess: value + '=' };
    assert.equal(
      await readCookie({ variables: invalid } as Context, 'sess'),
      undefined,
    );
    assert.equal(
      await readCookie({ variables: padded } as Context, 'sess'),
      undefined,
    );
  });

  /** @see [Requirement 25](../README.md#req-25) */
  test('rejects an expired cookie even if presented by the browser', async () => {
    const cookie_sess = await issue({}, -1);
    const variables: NginxVariables = { ...defaults, cookie_sess };
    assert.equal(await readCookie({ variables } as Context, 'sess'), undefined);
  });

  /** @see [Requirement 24](../README.md#req-24) */
  test('zero lifetime omits Max-Age and disables server-side cookie expiration', async (t) => {
    const now = t.mock.method(Date, 'now', () => 0);
    const variables: NginxVariables = {
      ...defaults,
      session_cookie_expire: '0',
    };
    const ctx = { variables, headersOut: {} } as Context;
    await writeCookie(ctx, 'sess', {});
    const cookies = ctx.headersOut['Set-Cookie'];
    assert.ok(cookies);
    assert.doesNotMatch(cookies[0], /Max-Age/);
    variables.cookie_sess = cookies[0].split(';', 1)[0].split('=')[1];
    now.mock.mockImplementation(() => 31 * 24 * 3600 * 1000);
    assert.deepEqual(await readCookie(ctx, 'sess'), {});
  });

  test('sets and clears the session cookie with the configured scope', async () => {
    const variables: NginxVariables = {
      ...defaults,
      session_cookie_name: 'sess',
      session_cookie_expire: '90',
      session_cookie_domain: 'example.org',
      session_cookie_path: '/app/',
      cookie_sess: 'previous',
    };
    const request = { variables, headersOut: {} } as Context;
    await writeCookie(request, 'sess', {});
    clearCookie(request, 'sess');
    const cookies = request.headersOut['Set-Cookie'];
    assert.ok(cookies);
    assert.match(
      cookies[0],
      /^sess=[\w-]+; Path=\/app\/; Domain=example\.org; Max-Age=90;/,
    );
    assert.match(
      cookies[1],
      /^sess=; Path=\/app\/; Domain=example\.org; Max-Age=0;/,
    );
  });
});
