import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';

import { secretFromFile } from '../src/secret.ts';

test('reads a secret verbatim and caches it by file path', (t) => {
  const secret = ' secret\n';
  t.mock.method(fs, 'readFileSync', () => secret);
  const set = t.mock.fn<NgxSharedDict['set']>();
  const cache: Partial<NgxSharedDict> = { get: () => undefined, set };

  assert.equal(secretFromFile('/client', cache as NgxSharedDict), secret);
  assert.deepEqual(set.mock.calls[0].arguments, ['/client', secret]);
});

test('returns a cached secret without reading the file', (t) => {
  const get = t.mock.fn(() => 'cached');
  const cache: Partial<NgxSharedDict> = { get };
  t.mock.method(fs, 'readFileSync', () => assert.fail());

  assert.equal(secretFromFile('/client', cache as NgxSharedDict), 'cached');
  assert.deepEqual(get.mock.calls[0].arguments, ['/client']);
});
