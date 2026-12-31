import assert from 'node:assert/strict';
import { afterEach, describe, test, type TestContext } from 'node:test';

import { verify } from '../src/jwt.ts';

function token(claims: object, kid = 'test', signature = 'test') {
  const header = Buffer.from(JSON.stringify({ alg: 'RS256', kid }));
  const payload = Buffer.from(
    JSON.stringify({
      sub: 'user',
      iat: 0,
      exp: Math.floor(Date.now() / 1000) + 300,
      ...claims,
    }),
  );
  return [header, payload, Buffer.from(signature)]
    .map((part) => part.toString('base64url'))
    .join('.');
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
    [issuer, JSON.stringify({ token_endpoint: issuer + '/token', jwks_uri })],
    [JSON.stringify([issuer, jwks_uri]), JSON.stringify([key])],
  ]);
}

describe('verify', () => {
  const iss = 'https://issuer';
  const uri = iss + '/keys';

  function setup(t: TestContext) {
    Object.assign(globalThis, {
      ngx: { shared: { oidc_providers: provider(t, iss) } },
    });
    t.after(() => Reflect.deleteProperty(globalThis, 'ngx'));
  }

  /** @see [Requirement 7](../README.md#req-7) */
  test('requires the ID token nonce to match the login nonce', async (t) => {
    setup(t);
    const login = { iss, aud: 'app', nonce: 'login' };
    const jwt = token({ iss, aud: 'app' });
    await assert.rejects(verify(jwt, uri, login), {
      message: 'Invalid JWT claims',
    });
    await assert.rejects(
      verify(token({ iss, aud: 'app', nonce: 'other' }), uri, login),
      { message: 'Invalid JWT claims' },
    );
    await verify(token({ iss, aud: 'app', nonce: 'login' }), uri, login);
  });

  /** @see [Requirement 43](../README.md#req-43) */
  test('rejects an unexpected issuer', async (t) => {
    setup(t);
    const jwt = token({ iss: 'https://other', aud: 'app' });
    await assert.rejects(verify(jwt, uri, { iss, aud: 'app' }), {
      message: 'Invalid JWT claims',
    });
  });

  /** @see [Requirement 39](../README.md#req-39) */
  test('rejects an unexpected audience', async (t) => {
    setup(t);
    const jwt = token({ iss, aud: 'other' });
    await assert.rejects(verify(jwt, uri, { iss, aud: 'app' }), {
      message: 'Invalid JWT claims',
    });
  });

  /** @see [Requirement 42](../README.md#req-42) */
  test('rejects an expired access token', async (t) => {
    setup(t);
    const jwt = token({ iss, aud: 'app', exp: 1 });
    await assert.rejects(verify(jwt, uri, { iss, aud: 'app' }), {
      message: 'Invalid JWT claims',
    });
  });

  /** @see [Requirement 40](../README.md#req-40) */
  test('rejects an access token before its validity period', async (t) => {
    setup(t);
    const jwt = token({ iss, aud: 'app', nbf: Date.now() / 1000 + 600 });
    await assert.rejects(verify(jwt, uri, { iss, aud: 'app' }), {
      message: 'Invalid JWT claims',
    });
  });

  /** @see [Requirement 39](../README.md#req-39) */
  test('matches audience arrays regardless of order', async (t) => {
    setup(t);
    const expected = { iss, aud: ['app', 'api'] };
    await verify(token({ iss, aud: ['api', 'app'] }), uri, expected);
    await assert.rejects(
      verify(token({ iss, aud: ['other', 'app'] }), uri, expected),
      { message: 'Invalid JWT claims' },
    );
  });

  /** @see [Requirement 45](../README.md#req-45) */
  test('requires a numeric iat claim', async (t) => {
    setup(t);
    const expected = { iss, aud: 'app' };
    await assert.rejects(
      verify(token({ ...expected, iat: undefined }), uri, expected),
      { message: 'Invalid JWT claims' },
    );
    await assert.rejects(
      verify(token({ ...expected, iat: '0' }), uri, expected),
      { message: 'Invalid JWT claims' },
    );
  });
});

describe('signing keys', () => {
  const issuer = 'https://issuer.example.org/tenant';
  const jwksUri = issuer + '/keys';

  afterEach(() => {
    Reflect.deleteProperty(globalThis, 'ngx');
  });

  /**
   * @see [Requirement 35](../README.md#req-35)
   * @see [Requirement 36](../README.md#req-36)
   */
  test('fetches the issuer’s JWKS and rejects a key intended for encryption', async (t) => {
    const fetch = t.mock.fn(async (_url: string) => ({
      status: 200,
      json: async () => ({
        keys: [{ kid: 'key', kty: 'RSA', use: 'enc', n: 'first', e: 'AQAB' }],
      }),
    }));
    Object.assign(globalThis, {
      ngx: { fetch, shared: { oidc_providers: new Map() } },
    });
    const expected = { iss: issuer, aud: 'app' };
    await assert.rejects(verify(token(expected, 'key'), jwksUri, expected), {
      message: 'Missing signing key',
    });
    assert.equal(fetch.mock.calls[0].arguments[0], jwksUri);
  });

  function signingKeys(t: TestContext) {
    const fetch = t.mock.fn(async () => ({
      status: 200,
      json: async () => ({
        keys: [{ kty: 'RSA', kid: 'one', e: 'AQAB', n: 'first' }],
      }),
    }));
    Object.assign(globalThis, {
      ngx: { fetch, shared: { oidc_providers: new Map() } },
    });
    t.mock.method(
      crypto.subtle,
      'importKey',
      async (_format: string, key: { n: string }) => key.n,
    );
    t.mock.method(
      crypto.subtle,
      'verify',
      async (_algorithm: object, key: string, signature: Buffer) =>
        signature.toString() === key,
    );
    function verifyToken(
      kid: string,
      signature: string,
      expectedIssuer = issuer,
      uri = jwksUri,
    ) {
      const expected = { iss: expectedIssuer, aud: 'app' };
      return verify(token(expected, kid, signature), uri, expected);
    }
    return { fetch, verifyToken };
  }

  /** @see [Requirement 34](../README.md#req-34) */
  test('caches signing keys by issuer and JWKS URI', async (t) => {
    const other = issuer + '/other';
    for (const { name, nextIssuer, uri, calls } of [
      { name: 'same issuer and JWKS URI', calls: 1 },
      { name: 'different issuer', nextIssuer: other, calls: 2 },
      { name: 'different JWKS URI', uri: issuer + '/new-keys', calls: 2 },
    ]) {
      await t.test(name, async (t) => {
        const { fetch, verifyToken } = signingKeys(t);
        await verifyToken('one', 'first');
        await verifyToken('one', 'first', nextIssuer, uri);
        assert.equal(fetch.mock.callCount(), calls);
      });
    }
  });

  /** @see [Requirement 37](../README.md#req-37) */
  test('reloads cached keys for an unknown kid', async (t) => {
    const { fetch, verifyToken } = signingKeys(t);
    await verifyToken('one', 'first');
    fetch.mock.mockImplementation(async () => ({
      status: 200,
      json: async () => ({
        keys: [{ kty: 'RSA', kid: 'two', e: 'AQAB', n: 'second' }],
      }),
    }));
    await verifyToken('two', 'second');
    assert.equal(fetch.mock.callCount(), 2);
  });

  /** @see [Requirement 43](../README.md#req-43) */
  test('rejects an invalid signature', async (t) => {
    const { verifyToken } = signingKeys(t);
    await assert.rejects(verifyToken('one', 'bad'), {
      message: 'Invalid signature',
    });
  });
});
