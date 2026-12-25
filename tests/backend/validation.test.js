import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { validateTicket } from '../../infra/lambdas/tickets/validation.mjs';
import { CATEGORIES, STATUSES, SLA_HOURS, USERS } from '../../infra/lambdas/tickets/constants.mjs';

// A ticket input that passes validation; each test overrides what it needs.
function validTicket(overrides = {}) {
  return {
    title: 'Card declined at ATM',
    description: 'Customer reports the debit card was declined.',
    category: CATEGORIES[0],
    sla: 'Low',
    status: 'Open',
    creator: USERS[0].id,
    resolver: null,
    ...overrides,
  };
}

describe('validateTicket (backend)', () => {
  it('returns an empty object for a valid ticket', () => {
    assert.deepEqual(validateTicket(validTicket()), {});
  });

  it('accepts every value in CATEGORIES, STATUSES, SLA_HOURS keys and USERS ids', () => {
    for (const category of CATEGORIES) {
      assert.deepEqual(validateTicket(validTicket({ category })), {}, `category ${category}`);
    }
    for (const status of STATUSES) {
      const overrides = status === 'Resolved' ? { status, resolver: USERS[1].id } : { status };
      assert.deepEqual(validateTicket(validTicket(overrides)), {}, `status ${status}`);
    }
    for (const sla of Object.keys(SLA_HOURS)) {
      assert.deepEqual(validateTicket(validTicket({ sla })), {}, `sla ${sla}`);
    }
    for (const user of USERS) {
      assert.deepEqual(validateTicket(validTicket({ creator: user.id })), {}, `creator ${user.id}`);
      assert.deepEqual(
        validateTicket(validTicket({ status: 'Resolved', resolver: user.id })),
        {},
        `resolver ${user.id}`,
      );
    }
  });

  describe('enum checks', () => {
    it('rejects a category outside CATEGORIES', () => {
      assert.deepEqual(validateTicket(validTicket({ category: 'Cryptocurrency' })), {
        category: 'Category is not a valid value.',
      });
    });

    it('rejects a creator outside the User_List', () => {
      assert.deepEqual(validateTicket(validTicket({ creator: 'u99' })), {
        creator: 'Creator is not a valid value.',
      });
    });

    it('rejects a resolver outside the User_List', () => {
      assert.deepEqual(validateTicket(validTicket({ status: 'Resolved', resolver: 'u99' })), {
        resolver: 'Resolver is not a valid value.',
      });
      assert.deepEqual(validateTicket(validTicket({ status: 'Open', resolver: 'u99' })), {
        resolver: 'Resolver is not a valid value.',
      });
    });

    it('rejects a status outside STATUSES', () => {
      assert.deepEqual(validateTicket(validTicket({ status: 'Pending' })), {
        status: 'Status is not a valid value.',
      });
    });

    it('rejects an sla outside the SLA_HOURS keys', () => {
      assert.deepEqual(validateTicket(validTicket({ sla: 'Urgent' })), {
        sla: 'SLA is not a valid value.',
      });
    });

    it('treats values as case-sensitive and does not match prototype keys', () => {
      assert.equal(validateTicket(validTicket({ sla: 'low' })).sla, 'SLA is not a valid value.');
      assert.equal(validateTicket(validTicket({ sla: 'toString' })).sla, 'SLA is not a valid value.');
      assert.equal(validateTicket(validTicket({ status: 'open' })).status, 'Status is not a valid value.');
      assert.equal(validateTicket(validTicket({ creator: 'U1' })).creator, 'Creator is not a valid value.');
    });

    it('rejects non-string values with the not-valid message', () => {
      assert.equal(validateTicket(validTicket({ category: 5 })).category, 'Category is not a valid value.');
      assert.equal(validateTicket(validTicket({ creator: {} })).creator, 'Creator is not a valid value.');
      assert.equal(validateTicket(validTicket({ status: [] })).status, 'Status is not a valid value.');
      assert.equal(validateTicket(validTicket({ sla: 4 })).sla, 'SLA is not a valid value.');
    });
  });

  describe('blank category and creator keep the shared "is required" messages', () => {
    for (const blank of [undefined, null, '']) {
      const label = blank === undefined ? 'undefined' : JSON.stringify(blank);

      it(`category ${label} -> Category is required.`, () => {
        assert.deepEqual(validateTicket(validTicket({ category: blank })), {
          category: 'Category is required.',
        });
      });

      it(`creator ${label} -> Creator is required.`, () => {
        assert.deepEqual(validateTicket(validTicket({ creator: blank })), {
          creator: 'Creator is required.',
        });
      });
    }
  });

  describe('blank resolver falls through to the shared Resolved rule', () => {
    for (const blank of [undefined, null, '']) {
      const label = blank === undefined ? 'undefined' : JSON.stringify(blank);

      it(`resolver ${label} with status Resolved -> required message`, () => {
        assert.deepEqual(validateTicket(validTicket({ status: 'Resolved', resolver: blank })), {
          resolver: 'Resolver is required when status is Resolved.',
        });
      });

      it(`resolver ${label} with a non-Resolved status -> no error`, () => {
        assert.deepEqual(validateTicket(validTicket({ status: 'Open', resolver: blank })), {});
      });
    }
  });

  describe('status and sla have no "is required" rule: null and "" are rejected', () => {
    for (const blank of [null, '']) {
      const label = JSON.stringify(blank);

      it(`status ${label} -> Status is not a valid value.`, () => {
        assert.deepEqual(validateTicket(validTicket({ status: blank })), {
          status: 'Status is not a valid value.',
        });
      });

      it(`sla ${label} -> SLA is not a valid value.`, () => {
        assert.deepEqual(validateTicket(validTicket({ sla: blank })), {
          sla: 'SLA is not a valid value.',
        });
      });
    }

    it('status and sla undefined are also rejected (defaults are applied by the service, not here)', () => {
      const errors = validateTicket(validTicket({ status: undefined, sla: undefined }));
      assert.equal(errors.status, 'Status is not a valid value.');
      assert.equal(errors.sla, 'SLA is not a valid value.');
    });
  });

  it('keeps the shared title and description messages', () => {
    assert.deepEqual(validateTicket(validTicket({ title: '', description: '' })), {
      title: 'Title is required.',
      description: 'Description is required.',
    });
  });

  it('collects several field errors at once', () => {
    assert.deepEqual(
      validateTicket(validTicket({ category: 'Nope', creator: '', status: null, sla: '' })),
      {
        category: 'Category is not a valid value.',
        creator: 'Creator is required.',
        status: 'Status is not a valid value.',
        sla: 'SLA is not a valid value.',
      },
    );
  });
});
