// Property 1: Next_Token round trip.
// **Validates: Requirements 4.3**
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import * as fc from 'fast-check';

import { encodeToken, decodeToken } from '../../../infra/lambdas/tickets/repository.mjs';

const CROCKFORD = [...'0123456789ABCDEFGHJKMNPQRSTVWXYZ'];
const MAX_MS = Date.UTC(9999, 11, 31, 23, 59, 59, 999);

// `<ISO Timestamp with ms>#TCK-<26 Crockford chars>`
const gsi1skArb = fc
  .tuple(
    fc.integer({ min: 0, max: MAX_MS }),
    fc.array(fc.constantFrom(...CROCKFORD), { minLength: 26, maxLength: 26 }),
  )
  .map(([ms, chars]) => `${new Date(ms).toISOString()}#TCK-${chars.join('')}`);

describe('next-token property', () => {
  it('Property 1: Next_Token round trip', () => {
    fc.assert(
      fc.property(gsi1skArb, (k) => {
        const token = encodeToken(k);
        assert.match(token, /^[A-Za-z0-9_-]+$/);
        assert.deepEqual(decodeToken(token), {
          GSI1PK: 'TICKETS',
          GSI1SK: k,
          PK: `TICKET#${k.slice(k.indexOf('#') + 1)}`,
          SK: 'TICKET',
        });
      }),
      { numRuns: 200 },
    );
  });
});
