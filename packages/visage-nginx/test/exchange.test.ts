import assert from 'node:assert/strict';
import fs from 'node:fs';
import { after, before, describe, mock, test } from 'node:test';

import { exchange } from '../src/exchange.ts';
import type { Context } from '../src/types.ts';

describe('exchange', () => {
  const Variables = (overrides: Partial<NginxVariables> = {}) =>
    ({
      session_client_id: 'https://edge.example.org',
      session_client_secret_file:
        '/run/secrets/VISAGE_ISSUER_EXAMPLE_ORG_APP_CLIENT_SECRET',
      exchange_endpoint: 'https://issuer.example.org/token',
      visage_exchange: 'id',
      visage_forward: 'access',
      ...overrides,
    }) as NginxVariables;

  const TestRequestContext = (overrides: Partial<Context> = {}) =>
    ({
      variables: Variables(),
      credential: { id_token: 'session-id', access_token: 'session-access' },
      ...overrides,
    }) as Context;

  before(() => {
    mock.method(fs, 'readFileSync', () => 'test:secret');
    Object.assign(globalThis, {
      ngx: {
        shared: { client_secrets: new Map() },
        fetch: () => assert.fail('Unexpected fetch'),
      },
    });
  });

  after(() => {
    mock.restoreAll();
    Reflect.deleteProperty(globalThis, 'ngx');
  });

  test('exchanges id token for access token', async (t) => {
    const request = TestRequestContext();
    const fetch = async (_url: string, options: { body: string }) => {
      const body = Object.fromEntries(new URLSearchParams(options.body));
      assert.deepEqual(body, {
        grant_type: 'urn:ietf:params:oauth:grant-type:token-exchange',
        subject_token: 'session-id',
        subject_token_type: 'urn:ietf:params:oauth:token-type:id_token',
        requested_token_type: 'urn:ietf:params:oauth:token-type:access_token',
      });
      return {
        status: 200,
        json: async () => ({
          issued_token_type: 'urn:ietf:params:oauth:token-type:access_token',
          token_type: 'Bearer',
          access_token: 'issued-access',
        }),
      };
    };
    t.mock.method(ngx, 'fetch', fetch);
    const next = t.mock.fn(async () => {});

    await exchange(request, next);

    assert.equal(next.mock.callCount(), 1);
    assert.equal(request.credential?.access_token, 'issued-access');
  });

  test('identifies a public client without sending credentials', async (t) => {
    const variables = Variables({ session_client_secret_file: undefined });
    const fetch = async (
      _url: string,
      options: { body: string; headers: Record<string, string> },
    ) => {
      const body = new URLSearchParams(options.body);
      assert.equal(body.get('client_id'), variables.session_client_id);
      assert.equal(body.has('client_secret'), false);
      assert.equal(options.headers.Authorization, undefined);
      return { status: 200, json: async () => ({ access_token: 'issued' }) };
    };
    t.mock.method(ngx, 'fetch', fetch);
    const request = TestRequestContext({ variables });

    await exchange(request, async () => {});

    assert.equal(request.credential?.access_token, 'issued');
  });

  test('exchanges access token for id token', async (t) => {
    const request = TestRequestContext({
      variables: Variables({ visage_exchange: 'access', visage_forward: 'id' }),
    });
    const fetch = async (_url: string, options: { body: string }) => {
      const body = Object.fromEntries(new URLSearchParams(options.body));
      assert.deepEqual(body, {
        grant_type: 'urn:ietf:params:oauth:grant-type:token-exchange',
        subject_token: 'session-access',
        subject_token_type: 'urn:ietf:params:oauth:token-type:access_token',
        requested_token_type: 'urn:ietf:params:oauth:token-type:id_token',
      });
      return {
        status: 200,
        json: async () => ({
          issued_token_type: 'urn:ietf:params:oauth:token-type:id_token',
          token_type: 'N_A',
          access_token: 'issued-id',
        }),
      };
    };
    t.mock.method(ngx, 'fetch', fetch);
    const next = t.mock.fn(async () => {});

    await exchange(request, next);

    assert.equal(next.mock.callCount(), 1);
    assert.equal(request.credential?.id_token, 'issued-id');
  });

  test('sends configured scopes and form-encoded exchange parameters', async (t) => {
    const variables = Variables({
      exchange_scope: 'read write',
      exchange_params: 'audience=reports&tenant=a%26b&subject_token=ignored',
    });
    const fetch = async (_url: string, options: { body: string }) => {
      const body = new URLSearchParams(options.body);
      assert.equal(body.get('scope'), 'read write');
      assert.equal(body.get('audience'), 'reports');
      assert.equal(body.get('tenant'), 'a&b');
      assert.deepEqual(body.getAll('subject_token'), ['session-id']);
      return { status: 200, json: async () => ({ access_token: 'issued' }) };
    };
    const request = TestRequestContext({ variables });
    t.mock.method(ngx, 'fetch', fetch);

    await exchange(request, async () => {});

    assert.equal(request.credential?.access_token, 'issued');
  });

  test('reads the client secret file once across exchanges', async (t) => {
    const path = '/run/secrets/VISAGE_CACHE_TEST_APP_CLIENT_SECRET';
    const variables = Variables({ session_client_secret_file: path });
    const read = t.mock.method(fs, 'readFileSync');
    t.mock.method(ngx, 'fetch', async () => ({
      status: 200,
      json: async () => ({ access_token: 'issued-access' }),
    }));
    const next = t.mock.fn(async () => {});

    await exchange(TestRequestContext({ variables }), next);
    await exchange(TestRequestContext({ variables }), next);

    assert.deepEqual(
      read.mock.calls.map((call) => call.arguments),
      [[path, 'utf8']],
    );
    assert.equal(next.mock.callCount(), 2);
  });

  test('stops when the session lacks a subject token', async (t) => {
    const request = TestRequestContext({
      credential: { access_token: 'session-access' },
    });
    const fetch = t.mock.method(ngx, 'fetch');
    const next = t.mock.fn(async () => {});

    await assert.rejects(exchange(request, next), {
      message: 'Missing token exchange configuration',
    });

    assert.equal(fetch.mock.callCount(), 0);
    assert.equal(next.mock.callCount(), 0);
  });

  test('preserves the session when denied exchange', async (t) => {
    const respond = t.mock.fn<Context['return']>();
    const request = TestRequestContext({ return: respond });
    const credential = { ...request.credential };
    const fetch = t.mock.method(ngx, 'fetch', async () => ({ status: 400 }));
    const next = t.mock.fn(async () => {});

    await exchange(request, next);

    assert.deepEqual(respond.mock.calls[0]?.arguments, [400]);
    assert.equal(fetch.mock.callCount(), 1);
    assert.deepEqual(request.credential, credential);
    assert.equal(next.mock.callCount(), 0);
  });
});
