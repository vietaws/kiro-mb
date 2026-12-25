// Tests for infra/lambdas/tickets/repository.mjs (Req 2.1, 2.2, 2.6, 2.7, 4.1-4.6, 5.5, 7.6, 7.7, 8.2).
// Written before the implementation (task 3.1): this file fails on import until task 3.2 adds
// repository.mjs. The repository receives the client and the command classes by injection
// (see the header of ./fake-ddb.js).
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { createRepository } from '../../infra/lambdas/tickets/repository.mjs';
import { HttpError } from '../../infra/lambdas/tickets/errors.mjs';
import { createFakeDdb } from './fake-ddb.js';

const TABLE = 'TestTicketTable';
const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const KEY_ATTRIBUTES = ['PK', 'SK', 'GSI1PK', 'GSI1SK', 'entityType', 'version'];

// Deterministic, valid Ticket_Id for index n: 'TCK-' + 26 Crockford chars, sorted like n.
function idFor(n) {
  let rest = n;
  let out = '';
  for (let i = 0; i < 26; i += 1) {
    out = CROCKFORD[rest % 32] + out;
    rest = Math.floor(rest / 32);
  }
  return `TCK-${out}`;
}

// Ticket n is created n seconds after ticket 0, so a higher n is newer.
function makeTicket(n, overrides = {}) {
  const createdDate = new Date(Date.UTC(2025, 0, 1, 0, 0, n)).toISOString();
  return {
    id: idFor(n),
    title: `Ticket ${n}`,
    description: `Description ${n}`,
    category: 'Cards',
    sla: 'Low',
    status: 'Open',
    creator: 'u1',
    resolver: null,
    createdDate,
    lastUpdatedDate: createdDate,
    resolvedDate: null,
    ...overrides,
  };
}

// Item as the repository must store it (independent copy of the key mapping in the design).
function itemFor(ticket, version = 1) {
  return {
    PK: `TICKET#${ticket.id}`,
    SK: 'TICKET',
    GSI1PK: 'TICKETS',
    GSI1SK: `${ticket.createdDate}#${ticket.id}`,
    entityType: 'Ticket',
    ...ticket,
    version,
  };
}

function setup({ pageCap = null, tickets = [] } = {}) {
  const ddb = createFakeDdb({ pageCap, items: tickets.map((t) => itemFor(t)) });
  const repo = createRepository({ client: ddb.client, tableName: TABLE, commands: ddb.commands });
  return { ddb, repo };
}

// Tickets 0..count-1, newest (highest n) first, i.e. the expected list order.
function newestFirst(count) {
  return Array.from({ length: count }, (_, n) => makeTicket(count - 1 - n));
}

function seededTickets(count) {
  return Array.from({ length: count }, (_, n) => makeTicket(n));
}

async function walk(repo, limit) {
  const pages = [];
  let nextToken;
  do {
    const page = await repo.list({ limit, nextToken });
    pages.push(page);
    nextToken = page.nextToken ?? undefined;
    assert.ok(pages.length < 500, 'page walk did not terminate');
  } while (nextToken !== undefined);
  return pages;
}

async function assertRejects(promise, status, check) {
  await assert.rejects(promise, (err) => {
    assert.ok(err instanceof HttpError, `expected HttpError, got ${err?.name}: ${err?.message}`);
    assert.equal(err.status, status);
    if (check) check(err);
    return true;
  });
}

const encodeToken = (payload) => Buffer.from(JSON.stringify(payload)).toString('base64url');

describe('repository key mapping and item conversion', () => {
  it('put stores PK, SK, GSI1PK, GSI1SK, entityType and version 1 (Req 2.1, 2.2)', async () => {
    const { ddb, repo } = setup();
    const ticket = makeTicket(3);
    await repo.put(ticket);

    const items = ddb.items();
    assert.equal(items.length, 1);
    assert.deepEqual(items[0], itemFor(ticket, 1));
    assert.equal(items[0].PK, `TICKET#${ticket.id}`);
    assert.equal(items[0].SK, 'TICKET');
    assert.equal(items[0].GSI1PK, 'TICKETS');
    assert.equal(items[0].GSI1SK, `${ticket.createdDate}#${ticket.id}`);
    assert.equal(items[0].entityType, 'Ticket');
    assert.equal(items[0].version, 1);
  });

  it('put uses attribute_not_exists(PK) and does not mutate its argument (Req 2.7, 5.5)', async () => {
    const { ddb, repo } = setup();
    const ticket = makeTicket(1);
    const copy = structuredClone(ticket);
    await repo.put(ticket);

    assert.deepEqual(ticket, copy);
    const putCall = ddb.calls.find((c) => c.name === 'PutCommand');
    assert.equal(putCall.input.TableName, TABLE);
    assert.equal(putCall.input.ConditionExpression, 'attribute_not_exists(PK)');
  });

  it('get returns {ticket, version} with key attributes, entityType and version stripped (Req 2.6)', async () => {
    const ticket = makeTicket(5, { status: 'Resolved', resolver: 'u2', resolvedDate: '2025-01-02T00:00:00.000Z' });
    const { repo } = setup({ tickets: [ticket] });

    const found = await repo.get(ticket.id);
    assert.deepEqual(found, { ticket, version: 1 });
    for (const attr of KEY_ATTRIBUTES) {
      assert.equal(attr in found.ticket, false, `${attr} must not be in the returned ticket`);
    }
  });

  it('get reads PK/SK with the default (eventually consistent) read', async () => {
    const ticket = makeTicket(2);
    const { ddb, repo } = setup({ tickets: [ticket] });
    await repo.get(ticket.id);

    const call = ddb.calls.find((c) => c.name === 'GetCommand');
    assert.equal(call.input.TableName, TABLE);
    assert.deepEqual(call.input.Key, { PK: `TICKET#${ticket.id}`, SK: 'TICKET' });
    assert.equal('ConsistentRead' in call.input, false);
  });

  it('get returns null for a missing ticket', async () => {
    const { repo } = setup({ tickets: [makeTicket(1)] });
    assert.equal(await repo.get(idFor(99)), null);
  });
});

describe('repository put', () => {
  it('rejects an existing id with HttpError 409 and leaves the stored item unchanged (Req 5.5)', async () => {
    const { ddb, repo } = setup();
    const ticket = makeTicket(1);
    await repo.put(ticket);
    await assertRejects(repo.put({ ...ticket, title: 'Overwrite attempt' }), 409);
    assert.deepEqual(ddb.items(), [itemFor(ticket, 1)]);
  });

  it('rethrows unexpected client errors unchanged', async () => {
    const { ddb, repo } = setup();
    const boom = new Error('boom');
    ddb.hooks.beforeSend = async () => {
      throw boom;
    };
    await assert.rejects(repo.put(makeTicket(1)), (err) => err === boom);
  });
});

describe('repository replace', () => {
  it('writes version + 1 and the new fields, keeping keys (Req 7.6)', async () => {
    const { ddb, repo } = setup();
    const ticket = makeTicket(1);
    await repo.put(ticket);

    const edited = { ...ticket, title: 'Edited', status: 'In Progress', lastUpdatedDate: '2025-02-01T00:00:00.000Z' };
    await repo.replace(edited, 1);

    assert.deepEqual(ddb.items(), [itemFor(edited, 2)]);
    assert.deepEqual(await repo.get(ticket.id), { ticket: edited, version: 2 });
  });

  it('conditions the write on attribute_exists(PK) AND version = :prev (Req 7.7)', async () => {
    const { ddb, repo } = setup();
    const ticket = makeTicket(1);
    await repo.put(ticket);
    await repo.replace({ ...ticket, title: 'Edited' }, 1);

    const putCalls = ddb.calls.filter((c) => c.name === 'PutCommand');
    const call = putCalls[putCalls.length - 1];
    assert.equal(call.input.ConditionExpression, 'attribute_exists(PK) AND version = :prev');
    assert.equal(call.input.ExpressionAttributeValues[':prev'], 1);
    assert.equal(call.input.Item.version, 2);
  });

  it('increments the version on every successful replace', async () => {
    const { repo } = setup();
    const ticket = makeTicket(1);
    await repo.put(ticket);
    await repo.replace({ ...ticket, title: 'v2' }, 1);
    await repo.replace({ ...ticket, title: 'v3' }, 2);
    const { ticket: stored, version } = await repo.get(ticket.id);
    assert.equal(version, 3);
    assert.equal(stored.title, 'v3');
  });

  it('rejects a stale expected version with HttpError 409 and writes nothing (Req 7.7)', async () => {
    const { ddb, repo } = setup();
    const ticket = makeTicket(1);
    await repo.put(ticket);
    await repo.replace({ ...ticket, title: 'First' }, 1);

    await assertRejects(repo.replace({ ...ticket, title: 'Stale' }, 1), 409);
    const { ticket: stored, version } = await repo.get(ticket.id);
    assert.equal(version, 2);
    assert.equal(stored.title, 'First');
    assert.equal(ddb.items().length, 1);
  });

  it('rejects a missing ticket with HttpError 404 (Req 7.6)', async () => {
    const { ddb, repo } = setup();
    await assertRejects(repo.replace(makeTicket(1), 1), 404);
    assert.deepEqual(ddb.items(), []);
  });

  it('returns 404 when the ticket is deleted between the service read and the write', async () => {
    const { ddb, repo } = setup();
    const ticket = makeTicket(1);
    await repo.put(ticket);

    let fired = false;
    ddb.hooks.beforeSend = async (name) => {
      if (name === 'PutCommand' && !fired) {
        fired = true;
        await repo.delete(ticket.id);
      }
    };
    await assertRejects(repo.replace({ ...ticket, title: 'Edited' }, 1), 404);
    assert.deepEqual(ddb.items(), []);
  });

  it('returns 409 when another write lands between the service read and the write (Req 7.7)', async () => {
    const { ddb, repo } = setup();
    const ticket = makeTicket(1);
    await repo.put(ticket);

    let fired = false;
    ddb.hooks.beforeSend = async (name) => {
      if (name === 'PutCommand' && !fired) {
        fired = true;
        await repo.replace({ ...ticket, title: 'Concurrent' }, 1);
      }
    };
    await assertRejects(repo.replace({ ...ticket, title: 'Mine' }, 1), 409);
    const { ticket: stored, version } = await repo.get(ticket.id);
    assert.equal(version, 2);
    assert.equal(stored.title, 'Concurrent');
  });
});

describe('repository delete', () => {
  it('removes an existing ticket with an attribute_exists(PK) condition (Req 8.1)', async () => {
    const { ddb, repo } = setup();
    const ticket = makeTicket(1);
    await repo.put(ticket);
    await repo.delete(ticket.id);

    assert.deepEqual(ddb.items(), []);
    const call = ddb.calls.find((c) => c.name === 'DeleteCommand');
    assert.equal(call.input.TableName, TABLE);
    assert.deepEqual(call.input.Key, { PK: `TICKET#${ticket.id}`, SK: 'TICKET' });
    assert.equal(call.input.ConditionExpression, 'attribute_exists(PK)');
  });

  it('rejects a missing ticket with HttpError 404 (Req 8.2)', async () => {
    const { repo } = setup({ tickets: [makeTicket(1)] });
    await assertRejects(repo.delete(idFor(99)), 404);
  });

  it('a second delete of the same id is 404', async () => {
    const { repo } = setup();
    const ticket = makeTicket(1);
    await repo.put(ticket);
    await repo.delete(ticket.id);
    await assertRejects(repo.delete(ticket.id), 404);
  });
});

describe('repository list', () => {
  it('returns an empty page with nextToken null when there are no tickets', async () => {
    const { repo } = setup();
    assert.deepEqual(await repo.list({ limit: 20 }), { items: [], nextToken: null });
  });

  it('queries GSI1 for GSI1PK = TICKETS, descending, Limit + 1, eventually consistent (Req 4.1)', async () => {
    const { ddb, repo } = setup({ tickets: seededTickets(3) });
    await repo.list({ limit: 20 });

    const query = ddb.calls.find((c) => c.name === 'QueryCommand');
    assert.equal(query.input.TableName, TABLE);
    assert.equal(query.input.IndexName, 'GSI1');
    assert.equal(query.input.ScanIndexForward, false);
    assert.equal(query.input.Limit, 21);
    assert.match(query.input.KeyConditionExpression, /GSI1PK/);
    assert.ok(Object.values(query.input.ExpressionAttributeValues).includes('TICKETS'));
    assert.equal('ConsistentRead' in query.input, false);
    assert.equal(query.input.ExclusiveStartKey, undefined);
  });

  it('returns tickets newest first with key attributes and version stripped (Req 2.6, 4.1)', async () => {
    const { repo } = setup({ tickets: seededTickets(3) });
    const page = await repo.list({ limit: 20 });

    assert.deepEqual(page, { items: newestFirst(3), nextToken: null });
    for (const item of page.items) {
      for (const attr of KEY_ATTRIBUTES) assert.equal(attr in item, false);
    }
  });

  it('orders tickets that share a createdDate by id, descending', async () => {
    const same = '2025-03-01T10:00:00.000Z';
    const tickets = [1, 2, 3].map((n) => makeTicket(n, { createdDate: same, lastUpdatedDate: same }));
    const { repo } = setup({ tickets });
    const page = await repo.list({ limit: 20 });
    assert.deepEqual(
      page.items.map((t) => t.id),
      [idFor(3), idFor(2), idFor(1)],
    );
  });

  it('pages 45 tickets as 20 / 20 / 5 with a null token only on the last page (Req 4.2-4.4)', async () => {
    const { repo } = setup({ tickets: seededTickets(45) });
    const expected = newestFirst(45);
    const pages = await walk(repo, 20);

    assert.deepEqual(
      pages.map((p) => p.items.length),
      [20, 20, 5],
    );
    assert.equal(typeof pages[0].nextToken, 'string');
    assert.equal(typeof pages[1].nextToken, 'string');
    assert.equal(pages[2].nextToken, null);
    assert.deepEqual(
      pages.flatMap((p) => p.items),
      expected,
    );
  });

  it('pages exactly 40 tickets as two pages, the second with nextToken null and no empty extra page (Req 4.4)', async () => {
    const { repo } = setup({ tickets: seededTickets(40) });
    const pages = await walk(repo, 20);

    assert.equal(pages.length, 2);
    assert.deepEqual(
      pages.map((p) => p.items.length),
      [20, 20],
    );
    assert.equal(typeof pages[0].nextToken, 'string');
    assert.equal(pages[1].nextToken, null);
    assert.deepEqual(
      pages.flatMap((p) => p.items),
      newestFirst(40),
    );
  });

  it('still returns exactly 2 pages for 40 tickets when DynamoDB cuts each response at the limit', async () => {
    // The fake attaches LastEvaluatedKey to a response that ends exactly at its cap.
    const { repo } = setup({ pageCap: 20, tickets: seededTickets(40) });
    const pages = await walk(repo, 20);

    assert.equal(pages.length, 2);
    assert.deepEqual(
      pages.map((p) => p.items.length),
      [20, 20],
    );
    assert.equal(pages[1].nextToken, null);
  });

  it('returns a single page with nextToken null when the ticket count equals the limit', async () => {
    const { repo } = setup({ tickets: seededTickets(20) });
    const page = await repo.list({ limit: 20 });
    assert.equal(page.items.length, 20);
    assert.equal(page.nextToken, null);
  });

  it('works when the DynamoDB page cap is smaller than the limit (continues on LastEvaluatedKey)', async () => {
    for (const pageCap of [1, 7, 19, 20, 21]) {
      const { repo } = setup({ pageCap, tickets: seededTickets(45) });
      const pages = await walk(repo, 20);
      assert.deepEqual(
        pages.map((p) => p.items.length),
        [20, 20, 5],
        `pageCap ${pageCap}`,
      );
      assert.equal(pages[2].nextToken, null, `pageCap ${pageCap}`);
      assert.deepEqual(
        pages.flatMap((p) => p.items),
        newestFirst(45),
        `pageCap ${pageCap}`,
      );
    }
  });

  it('honors a limit of 1 and a limit of 100', async () => {
    const { repo } = setup({ tickets: seededTickets(3) });
    const one = await walk(repo, 1);
    assert.deepEqual(
      one.map((p) => p.items.length),
      [1, 1, 1],
    );
    assert.equal(one[2].nextToken, null);

    const all = await repo.list({ limit: 100 });
    assert.equal(all.items.length, 3);
    assert.equal(all.nextToken, null);
  });

  it('nextToken is URL-safe base64url of JSON {v: 1, k: GSI1SK of the last returned ticket} (Req 4.3)', async () => {
    const { repo } = setup({ tickets: seededTickets(30) });
    const page = await repo.list({ limit: 20 });
    const last = page.items[page.items.length - 1];

    assert.match(page.nextToken, /^[A-Za-z0-9_-]+$/);
    const decoded = JSON.parse(Buffer.from(page.nextToken, 'base64url').toString('utf8'));
    assert.deepEqual(decoded, { v: 1, k: `${last.createdDate}#${last.id}` });
    assert.equal(page.nextToken, encodeToken({ v: 1, k: `${last.createdDate}#${last.id}` }));
  });

  it('resumes strictly after the cursor with a rebuilt ExclusiveStartKey (Req 4.3)', async () => {
    const { ddb, repo } = setup({ tickets: seededTickets(30) });
    const first = await repo.list({ limit: 20 });
    const last = first.items[first.items.length - 1];
    const second = await repo.list({ limit: 20, nextToken: first.nextToken });

    assert.deepEqual(second.items, newestFirst(30).slice(20));
    assert.equal(second.items.some((t) => t.id === last.id), false);

    const queries = ddb.calls.filter((c) => c.name === 'QueryCommand');
    assert.deepEqual(queries[queries.length - 1].input.ExclusiveStartKey, {
      GSI1PK: 'TICKETS',
      GSI1SK: `${last.createdDate}#${last.id}`,
      PK: `TICKET#${last.id}`,
      SK: 'TICKET',
    });
  });

  it('resumes from the same position when the cursor ticket was deleted (Req 4.5)', async () => {
    const { repo } = setup({ tickets: seededTickets(45) });
    const first = await repo.list({ limit: 20 });
    const cursorTicket = first.items[first.items.length - 1];
    await repo.delete(cursorTicket.id);

    const second = await repo.list({ limit: 20, nextToken: first.nextToken });
    assert.deepEqual(second.items, newestFirst(45).slice(20, 40));
    assert.equal(typeof second.nextToken, 'string');
    const third = await repo.list({ limit: 20, nextToken: second.nextToken });
    assert.deepEqual(third.items, newestFirst(45).slice(40));
    assert.equal(third.nextToken, null);
  });
});

describe('repository list: invalid nextToken (Req 4.6)', () => {
  const validK = `${makeTicket(5).createdDate}#${idFor(5)}`;
  const badTokens = {
    'not base64url (standard alphabet characters)': 'ab+/cd==',
    'not base64url (punctuation)': 'not a token!',
    'valid token with base64 padding': `${encodeToken({ v: 1, k: validK })}=`,
    'valid token with a trailing character': `${encodeToken({ v: 1, k: validK })}!`,
    'base64url of text that is not JSON': Buffer.from('definitely not json').toString('base64url'),
    'base64url of a JSON array': encodeToken([1, validK]),
    'base64url of JSON null': encodeToken(null),
    'base64url of a JSON string': encodeToken(validK),
    'wrong version 2': encodeToken({ v: 2, k: validK }),
    'wrong version "1" as string': encodeToken({ v: '1', k: validK }),
    'missing version': encodeToken({ k: validK }),
    'missing k': encodeToken({ v: 1 }),
    'k is not a string': encodeToken({ v: 1, k: 42 }),
    'k without a ticket id': encodeToken({ v: 1, k: '2025-01-01T00:00:00.000Z' }),
    'k with a non-ISO timestamp': encodeToken({ v: 1, k: `yesterday#${idFor(5)}` }),
    'k with a malformed ticket id': encodeToken({ v: 1, k: '2025-01-01T00:00:00.000Z#TCK-short' }),
    'k with a lowercase ticket id': encodeToken({ v: 1, k: `2025-01-01T00:00:00.000Z#${idFor(5).toLowerCase()}` }),
    'k with trailing text': encodeToken({ v: 1, k: `${validK}#extra` }),
    'k pointing at another partition': encodeToken({ v: 1, k: `2025-01-01T00:00:00.000Z#COMMENT-${idFor(5)}` }),
  };

  for (const [label, token] of Object.entries(badTokens)) {
    it(`rejects ${label} with HttpError 400 on field nextToken and never queries DynamoDB`, async () => {
      const { ddb, repo } = setup({ tickets: seededTickets(5) });
      await assertRejects(repo.list({ limit: 20, nextToken: token }), 400, (err) => {
        assert.ok(Array.isArray(err.errors), 'errors must be an array');
        assert.equal(err.errors.length, 1);
        assert.equal(err.errors[0].field, 'nextToken');
        assert.equal(typeof err.errors[0].message, 'string');
        assert.ok(err.errors[0].message.length > 0);
      });
      assert.equal(ddb.calls.length, 0);
    });
  }

  it('accepts a well-formed token that points at a ticket that never existed', async () => {
    const { repo } = setup({ tickets: seededTickets(5) });
    const token = encodeToken({ v: 1, k: `${makeTicket(2).createdDate}#${idFor(1000)}` });
    const page = await repo.list({ limit: 20, nextToken: token });
    assert.deepEqual(
      page.items.map((t) => t.id),
      [idFor(2), idFor(1), idFor(0)],
    );
  });
});
