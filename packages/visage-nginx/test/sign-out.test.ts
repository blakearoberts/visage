import assert from 'node:assert/strict';
import { test } from 'node:test';

import { sign_out } from '../src/sign-out.ts';
import type { Context } from '../src/types.ts';

/**
 * @see [Requirement 56](../README.md#req-56)
 * @see [Requirement 57](../README.md#req-57)
 * @see [Requirement 46](../README.md#req-46)
 */
test('logout preserves endpoint parameters and adds the ID token and return URI', async (t) => {
  const respond = t.mock.fn<Context['return']>();
  const variables: NginxVariables = {
    session_cookie_name: 'sess',
    session_issuer: 'https://issuer',
    end_session_endpoint: 'https://issuer/logout?client=app',
    post_logout_redirect_uri: 'https://app/',
  };
  const request: Partial<Context> = {
    credential: { id_token: 'session-id', access_token: 'session-access' },
    variables,
    headersOut: {},
    return: respond,
  };
  await sign_out(request as Context, async () => {});
  const [, location] = respond.mock.calls[0].arguments;
  const redirect = new URL(String(location));
  assert.equal(redirect.searchParams.get('client'), 'app');
  assert.equal(redirect.searchParams.get('id_token_hint'), 'session-id');
  assert.equal(
    redirect.searchParams.get('post_logout_redirect_uri'),
    'https://app/',
  );
});
