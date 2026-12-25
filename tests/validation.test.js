import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { validateTicket } from '../js/validation.js';
import { CATEGORIES, STATUSES, SLA_HOURS, USERS } from '../js/constants.js';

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

describe('validateTicket: valid input', () => {
  it('returns an empty object for a valid ticket', () => {
    assert.deepEqual(validateTicket(validTicket()), {});
  });
});

describe('validateTicket: title length (Req 2.2)', () => {
  it('rejects an empty title (0 chars)', () => {
    const errors = validateTicket(validTicket({ title: '' }));
    assert.equal(typeof errors.title, 'string');
    assert.ok(errors.title.length > 0);
  });

  it('accepts a 1-char title', () => {
    assert.equal(validateTicket(validTicket({ title: 'a' })).title, undefined);
  });

  it('accepts a 100-char title', () => {
    const errors = validateTicket(validTicket({ title: 'a'.repeat(100) }));
    assert.deepEqual(errors, {});
  });

  it('rejects a 101-char title', () => {
    const errors = validateTicket(validTicket({ title: 'a'.repeat(101) }));
    assert.equal(typeof errors.title, 'string');
    assert.ok(errors.title.length > 0);
  });

  it('rejects a missing title', () => {
    const { title, ...rest } = validTicket();
    assert.equal(typeof validateTicket(rest).title, 'string');
  });
});

describe('validateTicket: description length (Req 2.3)', () => {
  it('rejects an empty description (0 chars)', () => {
    const errors = validateTicket(validTicket({ description: '' }));
    assert.equal(typeof errors.description, 'string');
    assert.ok(errors.description.length > 0);
  });

  it('accepts a 1-char description', () => {
    assert.equal(validateTicket(validTicket({ description: 'a' })).description, undefined);
  });

  it('accepts a 2000-char description', () => {
    const errors = validateTicket(validTicket({ description: 'a'.repeat(2000) }));
    assert.deepEqual(errors, {});
  });

  it('rejects a 2001-char description', () => {
    const errors = validateTicket(validTicket({ description: 'a'.repeat(2001) }));
    assert.equal(typeof errors.description, 'string');
    assert.ok(errors.description.length > 0);
  });

  it('rejects a missing description', () => {
    const { description, ...rest } = validTicket();
    assert.equal(typeof validateTicket(rest).description, 'string');
  });
});

describe('validateTicket: required selections (Req 2.4)', () => {
  for (const missing of ['', null, undefined]) {
    it(`rejects category = ${JSON.stringify(missing) ?? 'undefined'}`, () => {
      const errors = validateTicket(validTicket({ category: missing }));
      assert.equal(typeof errors.category, 'string');
      assert.ok(errors.category.length > 0);
    });

    it(`rejects creator = ${JSON.stringify(missing) ?? 'undefined'}`, () => {
      const errors = validateTicket(validTicket({ creator: missing }));
      assert.equal(typeof errors.creator, 'string');
      assert.ok(errors.creator.length > 0);
    });
  }

  it('rejects an omitted category and creator, reporting both fields', () => {
    const { category, creator, ...rest } = validTicket();
    const errors = validateTicket(rest);
    assert.equal(typeof errors.category, 'string');
    assert.equal(typeof errors.creator, 'string');
  });

  it('accepts every defined category', () => {
    for (const category of CATEGORIES) {
      assert.deepEqual(validateTicket(validTicket({ category })), {}, category);
    }
  });
});

describe('validateTicket: multiple errors', () => {
  it('reports every failing field at once', () => {
    const errors = validateTicket(
      validTicket({ title: '', description: '', category: '', creator: '' }),
    );
    assert.deepEqual(Object.keys(errors).sort(), ['category', 'creator', 'description', 'title']);
  });
});

describe('validateTicket: Resolved requires a resolver (Req 4.2)', () => {
  for (const missing of [null, '', undefined]) {
    it(`rejects status Resolved with resolver = ${JSON.stringify(missing) ?? 'undefined'}`, () => {
      const errors = validateTicket(validTicket({ status: 'Resolved', resolver: missing }));
      assert.equal(typeof errors.resolver, 'string');
      assert.ok(errors.resolver.length > 0);
    });
  }

  it('accepts status Resolved with a resolver', () => {
    const errors = validateTicket(validTicket({ status: 'Resolved', resolver: USERS[1].id }));
    assert.deepEqual(errors, {});
  });

  it('does not require a resolver for Open, In Progress or Closed', () => {
    for (const status of ['Open', 'In Progress', 'Closed']) {
      const errors = validateTicket(validTicket({ status, resolver: null }));
      assert.deepEqual(errors, {}, status);
    }
  });
});

describe('validateTicket: unrestricted status transitions (Req 4.1)', () => {
  // validateTicket takes only the new ticket state, so a transition is
  // expressed as an edit whose previous status is carried in `previous`.
  // Validation must give the same result for every from/to pair.
  for (const from of STATUSES) {
    for (const to of STATUSES) {
      it(`allows ${from} -> ${to}`, () => {
        // A resolver is always present so that Resolved is a valid target.
        const resolver = USERS[1].id;
        const edited = validTicket({ status: to, resolver });
        const withPrevious = { ...edited, previousStatus: from };
        assert.deepEqual(validateTicket(withPrevious), {});
        assert.deepEqual(validateTicket(edited), {});
      });
    }
  }

  it('accepts every defined status on an otherwise valid ticket', () => {
    for (const status of STATUSES) {
      const errors = validateTicket(validTicket({ status, resolver: USERS[1].id }));
      assert.equal(errors.status, undefined, status);
      assert.deepEqual(errors, {}, status);
    }
  });

  it('accepts every defined SLA label', () => {
    for (const sla of Object.keys(SLA_HOURS)) {
      assert.deepEqual(validateTicket(validTicket({ sla })), {}, sla);
    }
  });
});
