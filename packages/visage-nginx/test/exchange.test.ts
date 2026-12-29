import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';

import { exchange } from '../src/exchange.ts';
import type { Context } from '../src/types.ts';

describe('exchange', () => {
  const issuer = 'https://issuer.example.org';
  const discovered = issuer + '/token';
  const defaults: NginxVariables = {
    session_client_id: 'https://edge.example.org',
    session_client_secret_file:
      '/run/secrets/VISAGE_ISSUER_EXAMPLE_ORG_APP_CLIENT_SECRET',
    session_issuer: issuer,
    visage_exchange: 'id',
    visage_forward: 'access',
  };
  const session = { id_token: 'session-id', access_token: 'session-access' };

  before(() => {
    Object.assign(globalThis, {
      ngx: {
        shared: {
          client_secrets: { get: () => 'secret' },
          oidc_providers: new Map([
            [issuer, JSON.stringify({ token_endpoint: discovered })],
          ]),
        },
        fetch: () => assert.fail('Unexpected fetch'),
      },
    });
  });

  after(() => {
    Reflect.deleteProperty(globalThis, 'ngx');
  });

  const types = {
    id: 'urn:ietf:params:oauth:token-type:id_token',
    access: 'urn:ietf:params:oauth:token-type:access_token',
  };
  for (const { from, to, tokenType, endpoint } of [
    {
      from: 'id',
      to: 'access',
      tokenType: 'Bearer',
      endpoint: issuer + '/oauth/token',
    },
    { from: 'access', to: 'id', tokenType: 'N_A', endpoint: undefined },
  ] as const) {
    /**
     * @see [Requirement 77](../README.md#req-77)
     * @see [Requirement 78](../README.md#req-78)
     * @see [Requirement 81](../README.md#req-81)
     */
    test(`exchanges the session ${from}_token for an ${to}_token`, async (t) => {
      const request: Partial<Context> = {
        variables: {
          ...defaults,
          exchange_endpoint: endpoint,
          visage_exchange: from,
          visage_forward: to,
        },
        credential: { ...session },
      };
      const issued = 'opaque-token';
      const fetch = t.mock.method(ngx, 'fetch', async () => ({
        status: 200,
        json: async () => ({
          issued_token_type: types[to],
          token_type: tokenType,
          access_token: issued,
        }),
      }));
      const next = t.mock.fn(async () => {});

      await exchange(request as Context, next);

      assert.equal(fetch.mock.callCount(), 1);
      const [url, options] = fetch.mock.calls[0].arguments;
      assert.equal(url, endpoint ?? discovered);
      assert.deepEqual(Object.fromEntries(new URLSearchParams(options?.body)), {
        grant_type: 'urn:ietf:params:oauth:grant-type:token-exchange',
        subject_token: session[`${from}_token`],
        subject_token_type: types[from],
        requested_token_type: types[to],
      });
      assert.equal(request.credential?.[`${to}_token`], issued);
      assert.equal(next.mock.callCount(), 1);
    });
  }

  /**
   * @see [Requirement 77](../README.md#req-77)
   * @see [Requirement 79](../README.md#req-79)
   * @see [Requirement 81](../README.md#req-81)
   */
  test('sends configured scopes and parameters without overriding the selected subject', async (t) => {
    const variables = {
      ...defaults,
      exchange_scope: 'read write',
      exchange_params: 'audience=reports&tenant=a%26b&subject_token=ignored',
    };
    const fetch = t.mock.method(ngx, 'fetch', async () => ({
      status: 200,
      json: async () => ({
        access_token: 'opaque-token',
        issued_token_type: types.access,
      }),
    }));

    const request: Partial<Context> = { variables, credential: { ...session } };
    await exchange(request as Context, async () => {});

    const body = new URLSearchParams(fetch.mock.calls[0].arguments[1]?.body);
    assert.equal(body.get('scope'), 'read write');
    assert.equal(body.get('audience'), 'reports');
    assert.equal(body.get('tenant'), 'a&b');
    assert.deepEqual(body.getAll('subject_token'), ['session-id']);
  });

  /**
   * @see [Requirement 29](../README.md#req-29)
   * @see [Requirement 68](../README.md#req-68)
   */
  test('returns 403 and preserves the session when exchange returns 400', async (t) => {
    const respond = t.mock.fn<Context['return']>();
    const request: Partial<Context> = {
      variables: defaults,
      credential: { ...session },
      return: respond,
    };
    t.mock.method(ngx, 'fetch', async () => ({
      status: 400,
      json: async () => ({ error: 'invalid_request' }),
    }));

    await exchange(request as Context, async () => assert.fail());

    assert.deepEqual(respond.mock.calls[0]?.arguments, [403]);
    assert.deepEqual(request.credential, session);
  });

  /** @see [Requirement 27](../README.md#req-27) */
  test('returns 502 when exchange returns 500', async (t) => {
    const respond = t.mock.fn<Context['return']>();
    const request: Partial<Context> = {
      variables: defaults,
      credential: session,
      return: respond,
    };
    t.mock.method(ngx, 'fetch', async () => ({
      status: 500,
      json: async () => ({ error: 'server_error' }),
    }));

    await exchange(request as Context, async () => assert.fail());

    assert.deepEqual(respond.mock.calls[0]?.arguments, [502]);
  });
});
