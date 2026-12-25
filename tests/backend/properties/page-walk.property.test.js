// Property 2: Page walk returns every ticket exactly once in order.
//
// **Validates: Requirements 4.1, 4.2, 4.3, 4.4, 4.5**
//
// For every ticket set, `limit`, fake page cap and optional deletion of the cursor ticket between
// two page fetches, following `nextToken` through `repository.list` until it is null returns each
// ticket exactly once, in createdDate desc then id desc order, with at most `limit` items per page
// and no empty page after the first.
//
// The cursor ticket is the last item of the page just fetched, so it has already been returned
// when it is deleted. It therefore still appears once, in its own page, and no other ticket is
// lost or repeated. Seeding goes through `repository.put`, so the key mapping is not duplicated.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fc from 'fast-check';

import { createRepository } from '../../../infra/lambdas/tickets/repository.mjs';
import { ulid } from '../../../infra/lambdas/tickets/ulid.mjs';
import { CATEGORIES, STATUSES, USERS } from '../../../infra/lambdas/tickets/constants.mjs';
import { createFakeDdb } from '../fake-ddb.js';

const TABLE = 'TestTicketTable';
const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const SLAS = ['Critical', 'High', 'Medium', 'Low'];

// A small pool of timestamps, so many tickets share a createdDate (ties are common).
const TIMESTAMP_POOL = [
  '2025-01-01T00:00:00.000Z',
  '2025-01-01T00:00:00.001Z',
  '2025-03-15T08:30:00.000Z',
  '2025-06-30T23:59:59.999Z',
  '2026-02-01T12:00:00.000Z',
];
const createdDateArb = fc.constantFrom(...TIMESTAMP_POOL);

// 'TCK-' + ulid time part (from ulid.mjs, arbitrary ms) + 16 Crockford chars drawn by fast-check,
// so a failing case is reproducible from the seed.
const idArb = fc
  .tuple(
    fc.integer({ min: 0, max: 2 ** 48 - 1 }),
    fc.array(fc.constantFrom(...CROCKFORD), { minLength: 16, maxLength: 16 }),
  )
  .map(([ms, suffix]) => `TCK-${ulid(ms).slice(0, 10)}${suffix.join('')}`);

const ticketArb = fc
  .record({
    id: idArb,
    title: fc.string({ minLength: 1, maxLength: 100 }).filter((s) => s.trim().length > 0),
    description: fc.string({ minLength: 1, maxLength: 200 }).filter((s) => s.trim().length > 0),
    category: fc.constantFrom(...CATEGORIES),
    sla: fc.constantFrom(...SLAS),
    status: fc.constantFrom(...STATUSES),
    creator: fc.constantFrom(...USERS.map((u) => u.id)),
    resolver: fc.option(fc.constantFrom(...USERS.map((u) => u.id)), { nil: null }),
    createdDate: createdDateArb,
  })
  .map((t) => ({
    ...t,
    lastUpdatedDate: t.createdDate,
    resolvedDate: t.status === 'Resolved' ? t.createdDate : null,
  }));

const ticketSetArb = fc.uniqueArray(ticketArb, {
  minLength: 0,
  maxLength: 120,
  size: 'max',
  selector: (t) => t.id,
});

// createdDate desc, then id desc (plain code-unit comparison, as DynamoDB compares strings).
const compareDesc = (a, b) => {
  if (a.createdDate !== b.createdDate) return a.createdDate < b.createdDate ? 1 : -1;
  if (a.id !== b.id) return a.id < b.id ? 1 : -1;
  return 0;
};

test('Property 2: Page walk returns every ticket exactly once in order', async () => {
  await fc.assert(
    fc.asyncProperty(
      ticketSetArb,
      // Weighted towards small values so most runs span several pages and several DynamoDB responses.
      fc.oneof(fc.integer({ min: 1, max: 12 }), fc.integer({ min: 1, max: 100 })),
      fc.oneof(fc.integer({ min: 1, max: 12 }), fc.integer({ min: 1, max: 150 })),
      fc.option(fc.nat({ max: 1000 }), { nil: null }),
      async (tickets, limit, pageCap, deleteSeed) => {
        const ddb = createFakeDdb({ pageCap });
        const repo = createRepository({ client: ddb.client, tableName: TABLE, commands: ddb.commands });
        for (const ticket of tickets) await repo.put(ticket);

        const expected = [...tickets].sort(compareDesc);
        const expectedPages = Math.max(1, Math.ceil(tickets.length / limit));
        const deleteAtPage = deleteSeed === null ? null : deleteSeed % expectedPages;

        const seen = [];
        let nextToken = null;
        let pageIndex = 0;
        do {
          // A correct walk needs at most expectedPages fetches; more means it is not terminating.
          assert.ok(pageIndex <= expectedPages, `walk did not end after ${pageIndex} pages`);
          const page = await repo.list({ limit, nextToken });

          assert.ok(page.items.length <= limit, `page ${pageIndex} has ${page.items.length} > ${limit} items`);
          if (pageIndex > 0) assert.ok(page.items.length > 0, `page ${pageIndex} is empty`);
          seen.push(...page.items);

          if (page.nextToken !== null && deleteAtPage === pageIndex) {
            // Delete the cursor ticket (last item of this page) before fetching the next page.
            const cursor = page.items[page.items.length - 1];
            await repo.delete(cursor.id);
            assert.equal(await repo.get(cursor.id), null);
          }
          nextToken = page.nextToken;
          pageIndex += 1;
        } while (nextToken !== null);

        assert.deepEqual(seen, expected);
        assert.equal(new Set(seen.map((t) => t.id)).size, seen.length, 'a ticket was returned twice');
      },
    ),
    { numRuns: 200 },
  );
});
