// Property 3: Validation parity with the front end.
//
// **Validates: Requirements 9.1**
//
// For all inputs from `validationInputArb`, the server-side `validateTicket`
// (infra/lambdas/tickets/validation.mjs) returns exactly the same
// `{field: message}` map as the front-end `validateTicket` (js/validation.js).
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import * as fc from 'fast-check';

import { validateTicket as serverValidate } from '../../../infra/lambdas/tickets/validation.mjs';
import { validateTicket as clientValidate } from '../../../js/validation.js';
import { CATEGORIES, STATUSES, SLA_HOURS, USERS } from '../../../infra/lambdas/tickets/constants.mjs';

const NUM_RUNS = 200;

// Strings whose length sits on or next to a boundary, plus arbitrary lengths.
function boundaryStringArb(boundaries, maxLength) {
  return fc.oneof(
    fc.constantFrom(...boundaries).map((n) => 'a'.repeat(n)),
    fc.integer({ min: 0, max: maxLength + 50 }).map((n) => 'b'.repeat(n)),
    fc.string({ maxLength: 20 }),
  );
}

// Values that are never strings.
const nonStringArb = fc.oneof(
  fc.constant(undefined),
  fc.constant(null),
  fc.integer(),
  fc.double(),
  fc.array(fc.string({ maxLength: 5 }), { maxLength: 3 }),
);

// Blank selection (undefined, null, '') or a value from the given set.
const blankArb = fc.constantFrom(undefined, null, '');
const selectionArb = (values) => fc.oneof(blankArb, fc.constantFrom(...values));

const userIds = USERS.map((u) => u.id);

const validationInputArb = fc.record({
  title: fc.oneof(boundaryStringArb([0, 1, 100, 101], 100), nonStringArb),
  description: fc.oneof(boundaryStringArb([0, 1, 2000, 2001], 2000), nonStringArb),
  category: selectionArb(CATEGORIES),
  creator: selectionArb(userIds),
  resolver: selectionArb(userIds),
  status: fc.constantFrom(...STATUSES),
  sla: fc.constantFrom(...Object.keys(SLA_HOURS)),
});

describe('validation parity', () => {
  it('Property 3: Validation parity with the front end', () => {
    fc.assert(
      fc.property(validationInputArb, (input) => {
        assert.deepStrictEqual(serverValidate(input), clientValidate(input));
      }),
      { numRuns: NUM_RUNS },
    );
  });
});
