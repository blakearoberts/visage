import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';

import { secretFromFile } from '../src/secret.ts';

/** @see [Requirement 16](../README.md#req-16) */
test('reads a secret verbatim and caches it by file path', (t) => {
  const secret = ' secret\n';
  const read = t.mock.method(fs, 'readFileSync', () => secret);
  const values = new Map<string, string>();
  const cache = {
    get: (path: string) => values.get(path),
    set(path: string, value: string) {
      values.set(path, value);
      return this;
    },
  } as NgxSharedDict;

  assert.equal(secretFromFile('/client', cache), secret);
  assert.equal(cache.get('/client'), secret);
  assert.equal(secretFromFile('/client', cache), secret);
  assert.equal(read.mock.callCount(), 1);
});
