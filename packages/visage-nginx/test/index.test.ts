import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import js_access, { type Context } from '../src/index.ts';

describe('js_access', () => {
  /** @see [Requirement 66](../README.md#req-66) */
  test('skips authentication and exchange when both policies are off', async (t) => {
    const variables: NginxVariables = {
      visage_session: 'off',
      visage_exchange: 'off',
    };
    const respond = t.mock.fn<Context['return']>();
    const request: Partial<Context> = { variables, return: respond };
    await js_access(request as Context);

    assert.equal(respond.mock.callCount(), 0);
  });

  /** @see [Requirement 65](../README.md#req-65) */
  test('clears stale authorization without credentials', async () => {
    const variables: NginxVariables = {
      visage_session: 'off',
      visage_exchange: 'off',
      visage_forward: 'id',
      visage_authorization: 'previous',
    };
    await js_access({ variables } as Context);

    assert.equal(variables.visage_authorization, '');
  });

  /** @see [Requirement 64](../README.md#req-64) */
  test('publishes declared ID token claims in NGINX variables', async () => {
    const variables: NginxVariables = {
      visage_session: 'off',
      visage_exchange: 'off',
      visage_claim_sub: '',
      visage_claim_email: '',
      visage_claim_exp: '',
      visage_claim_verified: '',
      visage_claim_groups: '',
    };
    const claims: Context['claims'] = {
      aud: 'app',
      exp: 42,
      iat: 0,
      iss: 'https://example.org',
      sub: 'user',
      email: 'user@example.org',
      verified: false,
      undeclared: 'hidden',
      groups: ['engineering', 'operations'],
    };
    await js_access({ variables, claims } as Context);

    assert.equal(variables.visage_claim_sub, 'user');
    assert.equal(variables.visage_claim_email, 'user@example.org');
    assert.equal(variables.visage_claim_exp, '42');
    assert.equal(variables.visage_claim_verified, 'false');
    assert.equal(variables.visage_claim_undeclared, undefined);
    assert.equal(variables.visage_claim_groups, 'engineering,operations');
  });

  /** @see [Requirement 65](../README.md#req-65) */
  test('forwards the ID token as a bearer credential', async () => {
    const variables: NginxVariables = {
      visage_session: 'off',
      visage_exchange: 'off',
      visage_forward: 'id',
      visage_authorization: '',
    };
    await js_access({
      variables,
      credential: { id_token: 'id-token', access_token: 'access-token' },
    } as Context);
    assert.equal(variables.visage_authorization, 'Bearer id-token');
  });

  /** @see [Requirement 65](../README.md#req-65) */
  test('forwards the access token as a bearer credential', async () => {
    const variables: NginxVariables = {
      visage_session: 'off',
      visage_exchange: 'off',
      visage_forward: 'access',
      visage_authorization: '',
    };
    await js_access({
      variables,
      credential: { id_token: 'id-token', access_token: 'access-token' },
    } as Context);
    assert.equal(variables.visage_authorization, 'Bearer access-token');
  });
});
