import assert from 'node:assert/strict';
import { afterEach, test, type TestContext } from 'node:test';

import { getIdentityProvider } from '../src/oidc.ts';
import type { Context } from '../src/types.ts';

const issuer = 'https://issuer.example.org/tenant';
const endpoints = {
  authorization_endpoint: issuer + '/auth',
  token_endpoint: issuer + '/token',
  jwks_uri: issuer + '/keys',
  end_session_endpoint: issuer + '/logout',
};

afterEach(() => {
  Reflect.deleteProperty(globalThis, 'ngx');
});

function context(session_issuer: string) {
  const ctx: Partial<Context> = { variables: { session_issuer } };
  return ctx as Context;
}

function discovery(t: TestContext, metadata = endpoints) {
  const fetch = t.mock.fn(async (_url: string) => ({
    status: 200,
    json: async () => ({ issuer, ...metadata, scopes_supported: ['openid'] }),
  }));
  Object.assign(globalThis, {
    ngx: { fetch, shared: { oidc_providers: new Map() } },
  });
  return fetch;
}

/** @see [Requirement 31](../README.md#req-31) */
test('discovers metadata at the issuer configuration URL', async (t) => {
  const fetch = discovery(t);
  await getIdentityProvider(context(issuer));
  assert.equal(
    fetch.mock.calls[0].arguments[0],
    issuer + '/.well-known/openid-configuration',
  );
});

/** @see [Requirement 30](../README.md#req-30) */
test('rejects metadata for a different issuer', async (t) => {
  discovery(t);
  await assert.rejects(
    getIdentityProvider(context('https://issuer.example.org/other')),
    {
      message: 'Invalid OIDC provider metadata',
    },
  );
});

/** @see [Requirement 33](../README.md#req-33) */
test('rejects an HTTP token endpoint for an HTTPS issuer', async (t) => {
  discovery(t, {
    ...endpoints,
    token_endpoint: 'http://issuer.example.org/token',
  });
  await assert.rejects(getIdentityProvider(context(issuer)), {
    message: 'Invalid OIDC provider metadata',
  });
});

/** @see [Requirement 34](../README.md#req-34) */
test('caches provider metadata by issuer', async (t) => {
  const other = issuer + '/other';
  const updated = {
    ...endpoints,
    token_endpoint: 'https://tokens.example.org:8443/new-token',
    scopes_supported: ['openid'],
  };
  for (const { name, nextIssuer, expected, calls } of [
    { name: 'same issuer', nextIssuer: issuer, expected: endpoints, calls: 1 },
    {
      name: 'different issuer',
      nextIssuer: other,
      expected: updated,
      calls: 2,
    },
  ]) {
    await t.test(name, async (t) => {
      const fetch = discovery(t);
      await getIdentityProvider(context(issuer));
      fetch.mock.mockImplementation(async () => ({
        status: 200,
        json: async () => ({ issuer: nextIssuer, ...updated }),
      }));
      assert.deepEqual(await getIdentityProvider(context(nextIssuer)), {
        issuer: nextIssuer,
        ...expected,
      });
      assert.equal(fetch.mock.callCount(), calls);
    });
  }
});
