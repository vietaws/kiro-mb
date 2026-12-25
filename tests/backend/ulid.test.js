import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { ulid } from '../../infra/lambdas/tickets/ulid.mjs';

const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const ULID_RE = new RegExp(`^[${ALPHABET}]{26}$`);

// Decode the 10-char time prefix (Crockford base32, big-endian) to milliseconds.
function decodeTime(id) {
  let value = 0;
  for (const ch of id.slice(0, 10)) {
    value = value * 32 + ALPHABET.indexOf(ch);
  }
  return value;
}

describe('ulid', () => {
  it('returns a 26-character string (10 time chars + 16 random chars)', () => {
    const id = ulid(1_700_000_000_000);
    assert.equal(typeof id, 'string');
    assert.equal(id.length, 26);
  });

  it('uses only the Crockford base32 alphabet (no I, L, O, U, lowercase)', () => {
    for (let i = 0; i < 200; i += 1) {
      assert.match(ulid(1_700_000_000_000 + i), ULID_RE);
    }
  });

  it('encodes the given millisecond timestamp in the first 10 characters', () => {
    const nowMs = 1_700_000_000_123;
    assert.equal(decodeTime(ulid(nowMs)), nowMs);
    assert.equal(ulid(0).slice(0, 10), '0000000000');
  });

  it('defaults nowMs to Date.now()', () => {
    const before = Date.now();
    const id = ulid();
    const after = Date.now();
    const encoded = decodeTime(id);
    assert.match(id, ULID_RE);
    assert.ok(encoded >= before && encoded <= after, `time prefix ${encoded} not in [${before}, ${after}]`);
  });

  it('sorts ids from different milliseconds by time', () => {
    const times = [0, 1, 2, 31, 32, 1000, 1_700_000_000_000, 1_700_000_000_001, 1_700_000_001_000];
    // Several random draws per ms so a lucky random suffix cannot hide a bad prefix.
    for (let round = 0; round < 20; round += 1) {
      const ids = times.map((t) => ulid(t));
      const sorted = [...ids].sort();
      assert.deepEqual(sorted, ids);
    }
  });

  it('generates 10 000 unique ids', () => {
    const nowMs = 1_700_000_000_000;
    const ids = new Set();
    for (let i = 0; i < 10_000; i += 1) {
      ids.add(ulid(nowMs));
    }
    assert.equal(ids.size, 10_000);
  });
});
