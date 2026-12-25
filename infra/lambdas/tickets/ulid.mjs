// ULID generator: 48-bit millisecond timestamp (10 chars) followed by
// 80 random bits (16 chars), Crockford base32. Ordering inside one
// millisecond is random; callers sort on `createdDate#id`.
import { webcrypto } from 'node:crypto';

const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const TIME_LENGTH = 10;
const RANDOM_BYTES = 10; // 80 bits -> 16 base32 chars
const MAX_TIME = 2 ** 48 - 1;

function encodeTime(nowMs) {
  if (!Number.isInteger(nowMs) || nowMs < 0 || nowMs > MAX_TIME) {
    throw new RangeError('ulid time must be an integer between 0 and 2^48 - 1');
  }
  let remaining = nowMs;
  let out = '';
  for (let i = 0; i < TIME_LENGTH; i += 1) {
    out = ALPHABET[remaining % 32] + out;
    remaining = Math.floor(remaining / 32);
  }
  return out;
}

function encodeRandom() {
  const bytes = webcrypto.getRandomValues(new Uint8Array(RANDOM_BYTES));
  let out = '';
  let buffer = 0;
  let bits = 0;
  for (const byte of bytes) {
    buffer = (buffer << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      out += ALPHABET[(buffer >> bits) & 31];
    }
    buffer &= (1 << bits) - 1;
  }
  return out;
}

export function ulid(nowMs = Date.now()) {
  return encodeTime(nowMs) + encodeRandom();
}
