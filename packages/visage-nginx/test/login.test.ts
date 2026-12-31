import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { after, before, test } from 'node:test';

import visage from '../src/index.ts';
import type { Context } from '../src/types.ts';

const issuer = 'https://issuer';
const variables: NginxVariables = {
  session_cookie_name: 'sess',
  session_client_id: 'app',
  session_issuer: issuer,
  scheme: 'https',
  http_host: 'app.example.org',
};

before(() => {
  const metadata = {
    authorization_endpoint: issuer + '/auth',
    token_endpoint: issuer + '/token',
  };
  Object.assign(globalThis, {
    ngx: {
      shared: {
        oidc_providers: new Map([[issuer, JSON.stringify(metadata)]]),
        client_secrets: { get: () => Buffer.alloc(32).toString('base64url') },
      },
      fetch: () => assert.fail('Unexpected fetch'),
    },
  });
});

after(() => {
  Reflect.deleteProperty(globalThis, 'ngx');
});

/**
 * @see [Requirement 47](../README.md#req-47)
 * @see [Requirement 52](../README.md#req-52)
 */
test('login redirects with HTTP 302 and the application callback URI', async (t) => {
  const respond = t.mock.fn<Context['return']>();
  const request: Partial<Context> = {
    variables,
    args: {},
    headersIn: {},
    headersOut: {},
    return: respond,
  };

  await visage.login(request as Context);

  const [status, location] = respond.mock.calls[0].arguments;
  assert.equal(status, 302);
  assert.equal(
    new URL(String(location)).searchParams.get('redirect_uri'),
    'https://app.example.org/session/callback',
  );
});

/**
 * @see [Requirement 5](../README.md#req-5)
 * @see [Requirement 9](../README.md#req-9)
 */
test('rejects a callback without its browser cookie', async (t) => {
  const respond = t.mock.fn<Context['return']>();
  const ctx: Partial<Context> = {
    args: { code: 'code', state: 'a'.repeat(43) },
    variables,
    return: respond,
  };
  await visage.callback(ctx as Context);
  assert.equal(respond.mock.callCount(), 1);
  assert.deepEqual(respond.mock.calls[0].arguments, [403]);
});

/**
 * @see [Requirement 2](../README.md#req-2)
 * @see [Requirement 49](../README.md#req-49)
 * @see [Requirement 52](../README.md#req-52)
 */
test('redeems the authorization code using the original redirect URI and PKCE verifier', async (t) => {
  const fetch = t.mock.method(ngx, 'fetch', async () => ({
    status: 502,
    json: async () => ({ error: 'server_error' }),
  }));
  const redirect = t.mock.fn<Context['return']>();
  const start: Partial<Context> = {
    return: redirect,
    variables,
    args: {},
    headersIn: {},
    headersOut: {},
  };
  await visage.login(start as Context);
  const [, location] = redirect.mock.calls[0].arguments;
  assert.ok(location);
  const params = new URL(String(location)).searchParams;
  const state = params.get('state');
  assert.ok(state);
  const pending = start.headersOut?.['Set-Cookie']?.[0];
  assert.ok(pending);
  const [name, value] = pending.split(';', 1)[0].split('=');
  const finish: Partial<Context> = {
    variables: { ...variables, ['cookie_' + name]: value },
    args: { code: 'code', state },
    headersOut: {},
    return: () => {},
  };
  await visage.callback(finish as Context);
  const [url, options] = fetch.mock.calls[0].arguments;
  assert.equal(url, issuer + '/token');
  const body = new URLSearchParams(options?.body);
  assert.equal(body.get('grant_type'), 'authorization_code');
  assert.equal(body.get('code'), 'code');
  assert.equal(body.get('redirect_uri'), params.get('redirect_uri'));
  const verifier = body.get('code_verifier');
  assert.ok(verifier);
  assert.equal(
    createHash('sha256').update(verifier).digest('base64url'),
    params.get('code_challenge'),
  );
});

/** @see [Requirement 4](../README.md#req-4) */
test('returns 400 when the issuer rejects the authorization grant', async (t) => {
  const fetch = t.mock.method(ngx, 'fetch', async () => ({
    status: 400,
    json: async () => ({ error: 'invalid_grant' }),
  }));
  const redirect = t.mock.fn<Context['return']>();
  const start: Partial<Context> = {
    return: redirect,
    variables,
    args: {},
    headersIn: {},
    headersOut: {},
  };
  await visage.login(start as Context);
  const [, location] = redirect.mock.calls[0].arguments;
  assert.ok(location);
  const state = new URL(String(location)).searchParams.get('state');
  assert.ok(state);
  const pending = start.headersOut?.['Set-Cookie']?.[0];
  assert.ok(pending);
  const [name, value] = pending.split(';', 1)[0].split('=');
  const respond = t.mock.fn<Context['return']>();
  const finish: Partial<Context> = {
    variables: { ...variables, ['cookie_' + name]: value },
    args: { code: 'code', state },
    headersOut: {},
    return: respond,
  };

  await visage.callback(finish as Context);

  assert.equal(fetch.mock.callCount(), 1);
  assert.deepEqual(respond.mock.calls[0].arguments, [400]);
});

/** @see [Requirement 1](../README.md#req-1) */
test('returns 400 for missing or malformed required callback parameters', async (t) => {
  const state = 'a'.repeat(43);
  const code = 'code';
  const cases: Record<string, string | string[]>[] = [
    { state },
    { code: '', state },
    { code: 'invalid\ncode', state },
    { code: 'codé', state },
    { code, error: 'access_denied', state },
    { error: '', state },
    { error: 'invalid\nerror', state },
    { error: ['access_denied', 'server_error'], state },
    { error: 'access_denied' },
    { code },
    { code, state: 'short' },
    { code: [code, code], state },
    { code, state: [state, state] },
  ];
  for (const args of cases) {
    const respond = t.mock.fn<Context['return']>();
    const request: Partial<Context> = {
      args: args as NginxHTTPArgs,
      variables,
      return: respond,
    };
    await visage.callback(request as Context);
    assert.deepEqual(respond.mock.calls[0].arguments, [400]);
  }
});

/** @see [Requirement 3](../README.md#req-3) */
test('handles OAuth errors and clears the pending login', async (t) => {
  const start: Partial<Context> = {
    variables,
    args: {},
    headersIn: {},
    headersOut: {},
    return: () => {},
  };
  await visage.login(start as Context);
  const pending = start.headersOut?.['Set-Cookie']?.[0];
  assert.ok(pending);
  const [name, value] = pending.split(';', 1)[0].split('=');
  const state = name.slice('sess_csrf_'.length);

  for (const [error, status] of [
    ['access_denied', 403],
    ['server_error', 502],
    ['temporarily_unavailable', 502],
    ['invalid_scope', 400],
  ] as const) {
    const respond = t.mock.fn<Context['return']>();
    const finish: Partial<Context> = {
      variables: { ...variables, ['cookie_' + name]: value },
      args: { error, state },
      headersOut: {},
      return: respond,
    };

    await visage.callback(finish as Context);

    assert.deepEqual(respond.mock.calls[0].arguments, [status]);
    assert.match(finish.headersOut?.['Set-Cookie']?.[0] ?? '', /Max-Age=0/);
  }
});
