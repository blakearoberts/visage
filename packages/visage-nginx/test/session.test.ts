import assert from 'node:assert/strict';
import { describe, test, type TestContext } from 'node:test';

import { authentication } from '../src/authentication.ts';
import { getSession, session } from '../src/session.ts';
import type { Context } from '../src/types.ts';

function token(claims: object) {
  const header = Buffer.from(JSON.stringify({ alg: 'RS256', kid: 'test' }));
  const payload = Buffer.from(
    JSON.stringify({
      sub: 'user',
      iat: 0,
      exp: Math.floor(Date.now() / 1000) + 300,
      ...claims,
    }),
  );
  return (
    header.toString('base64url') + '.' + payload.toString('base64url') + '.test'
  );
}

function provider(t: TestContext, issuer: string) {
  const jwks_uri = issuer + '/keys';
  const key = {
    kid: 'test',
    kty: 'RSA',
    e: 'AQAB',
    n: Buffer.alloc(256, 1).toString('base64url'),
  };
  t.mock.method(crypto.subtle, 'verify', async () => true);
  return new Map([
    [issuer, JSON.stringify({ issuer, token_endpoint: '/token', jwks_uri })],
    [JSON.stringify([issuer, jwks_uri]), JSON.stringify([key])],
  ]);
}

describe('session', () => {
  /** @see [Requirement 63](../README.md#req-63) */
  test('continues without credentials when there is no session cookie', async (t) => {
    const next = t.mock.fn(async () => {});
    const request: Partial<Context> = {
      variables: {
        session_cookie_name: 'sess',
        session_issuer: 'https://example.org',
        session_client_id: 'app',
      },
    };
    await session(request as Context, next);
    assert.equal(next.mock.callCount(), 1);
    assert.equal(request.credential, undefined);
  });

  /**
   * @see [Requirement 19](../README.md#req-19)
   * @see [Requirement 67](../README.md#req-67)
   */
  test('clears a malformed session cookie with Max-Age=0', async () => {
    const request: Partial<Context> = {
      variables: {
        session_cookie_name: 'sess',
        session_client_id: 'app',
        session_issuer: 'https://example.org',
        cookie_sess: 'current',
      },
      headersOut: {},
    };
    await session(request as Context, async () => {});
    assert.deepEqual(request.headersOut?.['Set-Cookie'], [
      'sess=; Path=/; Max-Age=0; Secure; HttpOnly; SameSite=Lax',
    ]);
  });

  /**
   * @see [Requirement 47](../README.md#req-47)
   * @see [Requirement 55](../README.md#req-55)
   * @see [Requirement 69](../README.md#req-69)
   */
  test('redirects a GET document navigation to login with its original URI', async (t) => {
    const respond = t.mock.fn<Context['return']>();
    const request: Partial<Context> = {
      return: respond,
      variables: {
        request_method: 'GET',
        request_uri: '/res/3?a=1&b=2',
        http_sec_fetch_mode: 'navigate',
        http_sec_fetch_dest: 'document',
      },
    };
    await authentication(request as Context, async () => assert.fail());
    assert.deepEqual(respond.mock.calls[0].arguments, [
      302,
      '/session/login?rd=' + encodeURIComponent('/res/3?a=1&b=2'),
    ]);
  });

  /**
   * @see [Requirement 47](../README.md#req-47)
   * @see [Requirement 69](../README.md#req-69)
   */
  test('redirects a HEAD document navigation to login', async (t) => {
    const respond = t.mock.fn<Context['return']>();
    const request: Partial<Context> = {
      return: respond,
      variables: {
        request_method: 'HEAD',
        request_uri: '/?',
        http_sec_fetch_mode: 'navigate',
        http_sec_fetch_dest: 'document',
      },
    };
    await authentication(request as Context, async () => assert.fail());
    const [status, location] = respond.mock.calls[0].arguments;
    assert.equal(status, 302);
    assert.equal(String(location).split('?')[0], '/session/login');
  });

  /** @see [Requirement 26](../README.md#req-26) */
  test('returns 401 for a POST navigation', async (t) => {
    const respond = t.mock.fn<Context['return']>();
    const request: Partial<Context> = {
      return: respond,
      variables: {
        request_method: 'POST',
        http_sec_fetch_mode: 'navigate',
        http_sec_fetch_dest: 'document',
      },
    };
    await authentication(request as Context, async () => assert.fail());
    assert.deepEqual(respond.mock.calls[0].arguments, [401]);
  });

  /** @see [Requirement 26](../README.md#req-26) */
  test('returns 401 for a CORS request', async (t) => {
    const respond = t.mock.fn<Context['return']>();
    const request: Partial<Context> = {
      return: respond,
      variables: {
        request_method: 'GET',
        http_sec_fetch_mode: 'cors',
        http_sec_fetch_dest: 'document',
      },
    };
    await authentication(request as Context, async () => assert.fail());
    assert.deepEqual(respond.mock.calls[0].arguments, [401]);
  });

  /** @see [Requirement 26](../README.md#req-26) */
  test('returns 401 for an iframe navigation', async (t) => {
    const respond = t.mock.fn<Context['return']>();
    const request: Partial<Context> = {
      return: respond,
      variables: {
        request_method: 'GET',
        http_sec_fetch_mode: 'navigate',
        http_sec_fetch_dest: 'iframe',
      },
    };
    await authentication(request as Context, async () => assert.fail());
    assert.deepEqual(respond.mock.calls[0].arguments, [401]);
  });

  /** @see [Requirement 42](../README.md#req-42) */
  test('retains the session subject after the ID token expires', async () => {
    const request: Partial<Context> = {
      credential: {
        id_token: token({ sub: 'alice', exp: 1 }),
        access_token: token({}),
      },
    };
    const session = await getSession(request as Context);
    assert.equal(session?.claims.sub, 'alice');
  });

  /**
   * @see [Requirement 71](../README.md#req-71)
   * @see [Requirement 73](../README.md#req-73)
   * @see [Requirement 76](../README.md#req-76)
   */
  test('retains the refresh token when the issuer omits a replacement', async (t) => {
    const access_token = token({ iss: 'https://example.org', aud: 'app' });
    Object.assign(globalThis, {
      ngx: {
        shared: {
          oidc_providers: provider(t, 'https://example.org'),
        },
        fetch: async () => ({
          status: 200,
          json: async () => ({ access_token }),
        }),
      },
    });
    t.after(() => Reflect.deleteProperty(globalThis, 'ngx'));
    const request: Partial<Context> = {
      variables: {
        session_issuer: 'https://example.org',
        session_client_id: 'app',
        session_scope: 'openid',
        visage_forward: 'id',
      },
      credential: {
        id_token: token({ iss: 'https://example.org', aud: 'app' }),
        access_token: token({ exp: 1 }),
        refresh_token: 'refresh',
      },
    };
    const restored = await getSession(request as Context);
    assert.equal(restored?.credential?.access_token, access_token);
    assert.equal(restored?.credential?.refresh_token, 'refresh');
  });

  /**
   * @see [Requirement 71](../README.md#req-71)
   * @see [Requirement 73](../README.md#req-73)
   */
  test('retains the identity and rotates credentials without a new ID token', async (t) => {
    const access_token = token({ iss: 'https://example.org', aud: 'app' });
    Object.assign(globalThis, {
      ngx: {
        shared: { oidc_providers: provider(t, 'https://example.org') },
        fetch: async () => ({
          status: 200,
          json: async () => ({ access_token, refresh_token: 'rotated' }),
        }),
      },
    });
    t.after(() => Reflect.deleteProperty(globalThis, 'ngx'));
    const claims = {
      iss: 'https://example.org',
      aud: 'app',
      sub: 'user',
      iat: 0,
      exp: 1,
    };
    const id_token = token(claims);
    const request: Partial<Context> = {
      variables: {
        session_issuer: 'https://example.org',
        session_client_id: 'app',
      },
      credential: {
        id_token,
        access_token: token({ exp: 1 }),
        refresh_token: 'refresh',
      },
    };
    const session = await getSession(request as Context);
    assert.deepEqual(session?.claims, claims);
    assert.equal(session?.credential?.id_token, id_token);
    assert.equal(session?.credential?.refresh_token, 'rotated');
  });

  /** @see [Requirement 74](../README.md#req-74) */
  test('rejects a refreshed ID token with a different subject', async (t) => {
    const iss = 'https://example.org';
    const aud = 'app';
    Object.assign(globalThis, {
      ngx: {
        shared: { oidc_providers: provider(t, iss) },
        fetch: async () => ({
          status: 200,
          json: async () => ({
            access_token: token({ iss, aud }),
            id_token: token({ iss, aud, sub: 'other' }),
          }),
        }),
      },
    });
    t.after(() => Reflect.deleteProperty(globalThis, 'ngx'));
    const request: Partial<Context> = {
      variables: { session_issuer: iss, session_client_id: aud },
      credential: {
        id_token: token({ sub: 'original' }),
        access_token: token({ exp: 1 }),
        refresh_token: 'refresh',
      },
    };
    await assert.rejects(getSession(request as Context), {
      message: 'Session subject changed during refresh',
    });
  });

  /** @see [Requirement 72](../README.md#req-72) */
  test('invalid_grant rejects the session during refresh', async (t) => {
    const fetch = async () => ({
      status: 400,
      json: async () => ({ error: 'invalid_grant' }),
    });
    Object.assign(globalThis, { ngx: { fetch } });
    t.after(() => Reflect.deleteProperty(globalThis, 'ngx'));

    const request: Partial<Context> = {
      variables: {
        session_issuer: 'https://example.org',
        session_client_id: 'app',
        session_authorization_endpoint: '/auth',
        session_token_endpoint: '/token',
        session_jwks_uri: '/keys',
      },
      credential: {
        id_token: token({}),
        access_token: token({ exp: 1 }),
        refresh_token: 'refresh',
      },
    };
    const session = await getSession(request as Context);
    assert.equal(session, undefined);
  });

  /** @see [Requirement 10](../README.md#req-10) */
  test('a rejected refresh does not clear the session cookie', async (t) => {
    const fetch = t.mock.fn(async () => ({
      status: 400,
      json: async () => ({ error: 'invalid_grant' }),
    }));
    Object.assign(globalThis, { ngx: { fetch } });
    t.after(() => Reflect.deleteProperty(globalThis, 'ngx'));

    const ctx: Partial<Context> = {
      variables: {
        session_issuer: 'https://example.org',
        session_client_id: 'app',
        session_authorization_endpoint: '/auth',
        session_token_endpoint: '/token',
        session_jwks_uri: '/keys',
        session_cookie_name: 'sess',
        cookie_sess: 'current',
      },
      credential: {
        id_token: token({}),
        access_token: token({ exp: 1 }),
        refresh_token: 'refresh',
      },
      headersOut: {},
      return: () => {},
    };
    await authentication(ctx as Context, async () => assert.fail());
    assert.equal(fetch.mock.callCount(), 1);
    assert.equal(ctx.headersOut?.['Set-Cookie'], undefined);
  });

  /** @see [Requirement 76](../README.md#req-76) */
  test('starts refreshing with 30 seconds left on the access token', async (t) => {
    const now = t.mock.method(Date, 'now', () => 0);
    const fetch = t.mock.fn(async () => ({
      status: 400,
      json: async () => ({ error: 'invalid_grant' }),
    }));
    Object.assign(globalThis, { ngx: { fetch } });
    t.after(() => Reflect.deleteProperty(globalThis, 'ngx'));

    const request: Partial<Context> = {
      variables: {
        session_issuer: 'https://example.org',
        session_client_id: 'app',
        session_authorization_endpoint: '/auth',
        session_token_endpoint: '/token',
        session_jwks_uri: '/keys',
      },
      credential: {
        id_token: token({}),
        access_token: token({ exp: 31 }),
        refresh_token: 'refresh',
      },
    };
    await getSession(request as Context);
    assert.equal(fetch.mock.callCount(), 0);

    now.mock.mockImplementation(() => 1000);
    await getSession(request as Context);
    assert.equal(fetch.mock.callCount(), 1);
  });

  /** @see [Requirement 76](../README.md#req-76) */
  test('without a refresh token the session lasts until access token expiry', async (t) => {
    const now = t.mock.method(Date, 'now', () => 0);
    const credential = { id_token: token({}), access_token: token({ exp: 1 }) };
    const request: Partial<Context> = { credential, variables: {} };

    assert.equal(
      (await getSession(request as Context))?.credential,
      credential,
    );

    now.mock.mockImplementation(() => 1000);
    assert.equal(await getSession(request as Context), undefined);
  });
});
