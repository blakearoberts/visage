import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createPublicKey, verify, type webcrypto } from 'node:crypto';
import {
  chmodSync,
  closeSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, beforeEach, describe, test } from 'node:test';

describe('sessions and exchange', () => {
  const env = {
    ...process.env,
    COMPOSE_FILE: 'test-e2e/exchange/compose.yaml',
    COMPOSE_PROJECT_NAME: `visage-nginx-exchange-${process.pid}`,
    VISAGE_TEST_SECRET: 'test-secret',
    VISAGE_COOKIE_SECRET: Buffer.alloc(32).toString('base64url'),
  };

  const output = join(import.meta.dirname, '..', 'test-results');
  const results = join(output, env.COMPOSE_PROJECT_NAME);
  const traces = join(results, 'traces.json');
  const connections: string[] = [];

  function curl(...args: string[]) {
    return execFileSync(
      'curl',
      [
        ...connections,
        '--fail',
        '--max-time',
        '3',
        '--no-progress-meter',
        '--noproxy',
        '*',
        ...args,
      ],
      { encoding: 'utf8', env },
    );
  }

  const edge = 'http://localhost';
  const issuer = 'http://dex:5556';

  let temp: string;
  let log: number;
  let cookieFile: string;
  let keys: (webcrypto.JsonWebKey & { kid: string })[];

  function hostPort(service: string, port: number) {
    return execFileSync('docker', ['compose', 'port', service, String(port)], {
      env,
      encoding: 'utf8',
    }).trim();
  }

  function connect() {
    connections.length = 0;
    connections.push(
      '--connect-to',
      'dex:5556:' + hostPort('dex', 5556),
      '--connect-to',
      'localhost:80:' + hostPort('edge', 80),
    );
    curl(
      '--retry',
      '3',
      '--retry-all-errors',
      '--retry-delay',
      '1',
      edge + '/session/login',
    );
  }

  before(() => {
    temp = mkdtempSync(join(tmpdir(), 'visage-nginx-'));
    cookieFile = join(temp, 'session');

    rmSync(output, { recursive: true, force: true });
    mkdirSync(results, { recursive: true, mode: 0o700 });
    writeFileSync(traces, '');
    chmodSync(traces, 0o666);
    log = openSync(join(results, 'compose.log'), 'w');

    execFileSync('docker', ['compose', 'up', '--build', '--detach'], {
      env,
      stdio: ['ignore', log, log],
    });
    connect();
    ({ keys } = JSON.parse(curl(issuer + '/keys')));
  });

  after(() => {
    if (temp) rmSync(temp, { recursive: true, force: true });
    if (log === undefined) return;
    try {
      execFileSync('docker', ['compose', 'down', '--volumes'], {
        env,
        stdio: ['ignore', log, log],
      });
    } finally {
      closeSync(log);
      unlinkSync(traces);
    }
  });

  beforeEach(() => {
    const login = new URL(
      curl(
        '--cookie-jar',
        cookieFile,
        '--output',
        '/dev/null',
        '--write-out',
        '%{redirect_url}',
        edge + '/session/login?rd=/profile',
      ),
    );
    curl(
      '--cookie',
      cookieFile,
      '--cookie-jar',
      cookieFile,
      '--location',
      issuer + '/auth/test' + login.search,
    );
  });

  function profile() {
    return curl(
      '--cookie',
      cookieFile,
      '--header',
      'Authorization: Bearer unrelated',
      '--header',
      'X-Auth-Request-User: unrelated',
      edge + '/profile',
    );
  }

  function claims(authorization: string) {
    const [header, payload, signature] = authorization.slice(7).split('.');
    const { kid, alg } = JSON.parse(
      Buffer.from(header, 'base64url').toString(),
    ) as { kid: string; alg: string };
    assert.equal(alg, 'RS256');
    const jwk = keys.find((key) => key.kid === kid);
    assert.ok(jwk);
    const key = createPublicKey({ key: jwk, format: 'jwk' });
    assert.ok(
      verify(
        'RSA-SHA256',
        Buffer.from(header + '.' + payload),
        key,
        Buffer.from(signature, 'base64url'),
      ),
    );
    const token = JSON.parse(Buffer.from(payload, 'base64url').toString()) as {
      iss: string;
      aud: string | string[];
      sub: string;
    };
    assert.equal(token.iss, issuer);
    return token;
  }

  /** @see [Requirement 64](../README.md#req-64) */
  test('forwards the session ID token and identity', () => {
    const [authorization, user, email] = profile().split('\n');
    const token = claims(authorization);
    assert.equal(token.aud, edge);
    assert.equal(user, token.sub);
    assert.equal(email, '');
  });

  /**
   * @see [Requirement 80](../README.md#req-80)
   * @see [Requirement 81](../README.md#req-81)
   */
  test('exchanges for the audience of the routed upstream', () => {
    for (const [path, audience] of [
      ['/resource/nested', 'http://resource'],
      ['/exchange/monthly', 'http://exchange'],
    ]) {
      const [authorization] = curl('--cookie', cookieFile, edge + path).split(
        '\n',
      );
      const token = claims(authorization);
      assert.deepEqual([...token.aud].sort(), [edge, audience].sort());
    }
  });

  test('exports the token exchange as a child of the edge request', async (t) => {
    const traceId = '123456789abcdef0123456789abcdef0';
    const parent = '0123456789abcdef';
    curl(
      '--cookie',
      cookieFile,
      '--header',
      `traceparent: 00-${traceId}-${parent}-01`,
      edge + '/resource',
    );

    type Span = {
      traceId: string;
      spanId: string;
      parentSpanId: string;
      kind: number;
      name: string;
    };
    await t.waitFor(
      () => {
        const spans: Span[] = [];
        for (const line of readFileSync(traces, 'utf8').trim().split('\n')) {
          for (const resource of JSON.parse(line).resourceSpans) {
            for (const scope of resource.scopeSpans) spans.push(...scope.spans);
          }
        }
        const trace = spans
          .filter((span) => span.traceId === traceId)
          .sort((a, b) => a.kind - b.kind);
        assert.partialDeepStrictEqual(
          { length: trace.length, trace },
          {
            length: 2,
            trace: [
              { kind: 2, name: 'GET /', parentSpanId: parent },
              { kind: 3, name: 'POST', parentSpanId: trace[0]?.spanId },
            ],
          },
        );
      },
      { interval: 5 },
    );
  });

  /** @see [Requirement 23](../README.md#req-23) */
  test('retains a session across an edge restart', () => {
    const first = profile();
    execFileSync('docker', ['compose', 'restart', 'edge'], {
      env,
      stdio: ['ignore', log, log],
    });
    connect();
    assert.equal(profile(), first);
  });

  /**
   * @see [Requirement 62](../README.md#req-62)
   * @see [Requirement 59](../README.md#req-59)
   */
  test('sign-out clears the authenticated session', () => {
    assert.match(readFileSync(cookieFile, 'utf8'), /\t__Host-sess\t/);
    const redirect = curl(
      '--cookie',
      cookieFile,
      '--cookie-jar',
      cookieFile,
      '--output',
      '/dev/null',
      '--write-out',
      '%{redirect_url}',
      edge + '/session/logout',
    );
    assert.equal(redirect, edge + '/');
    assert.doesNotMatch(readFileSync(cookieFile, 'utf8'), /\t__Host-sess\t/);
  });
});
