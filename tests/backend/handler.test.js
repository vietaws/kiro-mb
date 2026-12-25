// Tests for infra/lambdas/tickets/router.mjs (and the service behind it), driven through
// `route(event, deps)`. Covers Req 2.6, 3.2, 3.5, 4.2, 4.6, 5.1-5.4, 6.1, 6.2, 7.1-7.10, 8.1, 8.2,
// 9.3-9.5, 9.7, 9.8, 10.4.
//
// Written before the implementation (task 4.1): this file fails on import until task 4.2 adds
// router.mjs and service.mjs.
//
// CONTRACT that task 4.2 must follow
//   route(event, deps) -> Promise<{ statusCode, headers, body }>
//   event: API Gateway HTTP API payload format 2.0 (`routeKey`, `pathParameters.id`,
//          `queryStringParameters`, `body`, `isBase64Encoded`). Only `routeKey` selects the operation.
//   deps:  { repo, now, newId }
//            repo   = createRepository(...) (get/put/replace/delete/list, see repository.mjs)
//            now()  -> Timestamp string (ISO 8601 UTC with milliseconds)
//            newId()-> the 26-char ULID part only; the service prefixes `TCK-`
//   Result: `body` is a JSON string, omitted (undefined or '') for 204. `headers` holds
//          `content-type: application/json` for every status except 204, and never any
//          `Access-Control-*` header. Errors: {message} or, for validation,
//          {message: 'Validation failed', errors: [{field, message}]}. Unexpected errors are logged
//          with console.error and return 500 {message: 'Internal server error'} (no details).
//   Reads are eventually consistent by design, so nothing here asserts ConsistentRead.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { route } from '../../infra/lambdas/tickets/router.mjs';
import { createRepository } from '../../infra/lambdas/tickets/repository.mjs';
import { createFakeDdb } from './fake-ddb.js';

const TABLE = 'T';
const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const ID_PATTERN = /^TCK-[0-9A-HJKMNP-TV-Z]{26}$/;
const STATUSES = ['Open', 'In Progress', 'Resolved', 'Closed'];
const TICKET_KEYS = [
  'category',
  'createdDate',
  'creator',
  'description',
  'id',
  'lastUpdatedDate',
  'resolvedDate',
  'resolver',
  'sla',
  'status',
  'title',
];
const STORAGE_KEYS = ['PK', 'SK', 'GSI1PK', 'GSI1SK', 'entityType', 'version'];

const T0 = '2025-03-01T10:00:00.000Z';
const T1 = '2025-03-01T11:00:00.000Z';
const T2 = '2025-03-01T12:00:00.000Z';
const OLD = '2025-02-01T09:00:00.000Z';

const VALID_BODY = Object.freeze({
  title: 'Card declined abroad',
  description: 'Customer card was declined at an overseas merchant.',
  category: 'Cards',
  creator: 'u1',
});

// ---------------------------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------------------------

// 26-char Crockford string for n (sorted like n).
function ulidPart(n) {
  let rest = n;
  let out = '';
  for (let i = 0; i < 26; i += 1) {
    out = CROCKFORD[rest % 32] + out;
    rest = Math.floor(rest / 32);
  }
  return out;
}
const idFor = (n) => `TCK-${ulidPart(n)}`;

function hasKeyDeep(value, keys) {
  if (Array.isArray(value)) return value.some((v) => hasKeyDeep(v, keys));
  if (value && typeof value === 'object') {
    return Object.entries(value).some(([k, v]) => keys.includes(k) || hasKeyDeep(v, keys));
  }
  return false;
}

// Shared invariants checked on every response returned by `ctx.call`.
function checkEnvelope(res) {
  assert.ok(Number.isInteger(res.statusCode), 'statusCode must be an integer');
  assert.ok(res.headers && typeof res.headers === 'object', 'headers must be an object');
  const names = Object.keys(res.headers).map((h) => h.toLowerCase());
  assert.ok(!names.some((h) => h.startsWith('access-control-')), 'no Access-Control-* headers (Req 10.4)');
  if (res.statusCode === 204) {
    assert.ok(res.body === undefined || res.body === '', '204 must have no body');
    return undefined;
  }
  const contentType = Object.entries(res.headers).find(([k]) => k.toLowerCase() === 'content-type');
  assert.equal(contentType?.[1], 'application/json');
  assert.equal(typeof res.body, 'string', 'body must be a JSON string');
  const parsed = JSON.parse(res.body);
  assert.ok(!hasKeyDeep(parsed, STORAGE_KEYS), 'response must not expose storage attributes or version (Req 2.6)');
  return parsed;
}

// Builds an HTTP API payload 2.0 event.
//   opts: id, query, json (object -> JSON string), raw (string body), base64 (encode the body)
function ev(routeKey, { id, query, json, raw, base64 = false } = {}) {
  const [method = 'GET', template = '/'] = (routeKey ?? '').split(' ');
  const path = template.replace('{id}', id ?? '');
  const event = {
    version: '2.0',
    routeKey,
    rawPath: `/dev${path}`,
    rawQueryString: query ? new URLSearchParams(query).toString() : '',
    headers: { 'content-type': 'application/json', origin: 'http://localhost:8080' },
    requestContext: { stage: 'dev', http: { method, path: `/dev${path}` } },
    isBase64Encoded: base64,
  };
  if (query) event.queryStringParameters = query;
  if (id !== undefined) event.pathParameters = { id };
  const text = json !== undefined ? JSON.stringify(json) : raw;
  if (text !== undefined) event.body = base64 ? Buffer.from(text, 'utf8').toString('base64') : text;
  return event;
}

function createContext({ newId } = {}) {
  const ddb = createFakeDdb();
  const repo = createRepository({ client: ddb.client, tableName: TABLE, commands: ddb.commands });
  const clock = { value: T0 };
  const issued = [];
  let counter = 0;
  const nextId =
    newId ??
    (() => {
      counter += 1;
      const part = ulidPart(counter);
      issued.push(part);
      return part;
    });
  const deps = { repo, now: () => clock.value, newId: nextId };
  const ctx = {
    ddb,
    repo,
    clock,
    issued,
    deps,
    // Invokes the router, checks the envelope invariants and returns {res, body}.
    async call(event) {
      const res = await route(event, deps);
      return { res, status: res.statusCode, body: checkEnvelope(res) };
    },
    // Inserts a ticket directly through the repository, then clears the call log.
    async seed(n = 1, overrides = {}) {
      const createdDate = new Date(Date.UTC(2025, 0, 1, 0, 0, n)).toISOString();
      const ticket = {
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
      await repo.put(ticket);
      ddb.calls.length = 0;
      return ticket;
    },
    stored: (id) => ddb.items().find((item) => item.id === id),
  };
  return ctx;
}

const fieldsOf = (body) => body.errors.map((e) => e.field).sort();
const messageFor = (body, field) => body.errors.find((e) => e.field === field)?.message;

function assertValidationFailed(result, expectedFields) {
  assert.equal(result.status, 400);
  assert.equal(result.body.message, 'Validation failed');
  assert.ok(Array.isArray(result.body.errors));
  for (const e of result.body.errors) {
    assert.deepEqual(Object.keys(e).sort(), ['field', 'message']);
    assert.equal(typeof e.message, 'string');
  }
  assert.deepEqual(fieldsOf(result.body), [...expectedFields].sort());
}

function assertMessage(result, status, message) {
  assert.equal(result.status, status);
  assert.deepEqual(result.body, { message });
}

function assertNotFound(result) {
  assert.equal(result.status, 404);
  assert.equal(typeof result.body.message, 'string');
  assert.ok(result.body.message.length > 0);
}

// ---------------------------------------------------------------------------------------------
// POST /tickets
// ---------------------------------------------------------------------------------------------

describe('POST /tickets', () => {
  it('creates a ticket: 201, defaults, ids and timestamps (Req 5.1, 5.2, 5.3)', async () => {
    const ctx = createContext();
    const result = await ctx.call(ev('POST /tickets', { json: VALID_BODY }));

    assert.equal(result.status, 201);
    assert.equal(ctx.issued.length, 1);
    assert.deepEqual(result.body, {
      id: `TCK-${ctx.issued[0]}`,
      title: VALID_BODY.title,
      description: VALID_BODY.description,
      category: 'Cards',
      sla: 'Low',
      status: 'Open',
      creator: 'u1',
      resolver: null,
      createdDate: T0,
      lastUpdatedDate: T0,
      resolvedDate: null,
    });
    assert.match(result.body.id, ID_PATTERN);
    assert.deepEqual(Object.keys(result.body).sort(), TICKET_KEYS);
  });

  it('stores the item with the single-table keys and version 1 (Req 2.1, 2.2, 2.7)', async () => {
    const ctx = createContext();
    const { body } = await ctx.call(ev('POST /tickets', { json: VALID_BODY }));
    const items = ctx.ddb.items();
    assert.equal(items.length, 1);
    assert.equal(items[0].PK, `TICKET#${body.id}`);
    assert.equal(items[0].SK, 'TICKET');
    assert.equal(items[0].GSI1PK, 'TICKETS');
    assert.equal(items[0].GSI1SK, `${T0}#${body.id}`);
    assert.equal(items[0].entityType, 'Ticket');
    assert.equal(items[0].version, 1);
  });

  it('the created ticket is returned by GET /tickets/{id}', async () => {
    const ctx = createContext();
    const created = await ctx.call(ev('POST /tickets', { json: VALID_BODY }));
    const fetched = await ctx.call(ev('GET /tickets/{id}', { id: created.body.id }));
    assert.equal(fetched.status, 200);
    assert.deepEqual(fetched.body, created.body);
  });

  it('keeps explicit sla and status; a non-Resolved status gets resolvedDate null (Req 5.2, 5.3)', async () => {
    const ctx = createContext();
    const { status, body } = await ctx.call(
      ev('POST /tickets', { json: { ...VALID_BODY, sla: 'Critical', status: 'In Progress' } }),
    );
    assert.equal(status, 201);
    assert.equal(body.sla, 'Critical');
    assert.equal(body.status, 'In Progress');
    assert.equal(body.resolvedDate, null);
  });

  it('defaults sla to Low and status to Open only when the keys are absent (Req 5.3)', async () => {
    const ctx = createContext();
    const onlySla = await ctx.call(ev('POST /tickets', { json: { ...VALID_BODY, status: 'Closed' } }));
    assert.equal(onlySla.body.sla, 'Low');
    assert.equal(onlySla.body.status, 'Closed');
    const onlyStatus = await ctx.call(ev('POST /tickets', { json: { ...VALID_BODY, sla: 'High' } }));
    assert.equal(onlyStatus.body.sla, 'High');
    assert.equal(onlyStatus.body.status, 'Open');
  });

  for (const field of ['sla', 'status']) {
    for (const value of [null, '']) {
      it(`rejects an explicit ${field}: ${JSON.stringify(value)} with 400 on ${field} (Req 9.7)`, async () => {
        const ctx = createContext();
        const result = await ctx.call(ev('POST /tickets', { json: { ...VALID_BODY, [field]: value } }));
        assertValidationFailed(result, [field]);
        assert.equal(messageFor(result.body, field), field === 'sla' ? 'SLA is not a valid value.' : 'Status is not a valid value.');
        assert.equal(ctx.ddb.items().length, 0);
      });
    }
  }

  it('sets resolvedDate to now when created as Resolved (Req 5.2)', async () => {
    const ctx = createContext();
    const { status, body } = await ctx.call(
      ev('POST /tickets', { json: { ...VALID_BODY, status: 'Resolved', resolver: 'u2' } }),
    );
    assert.equal(status, 201);
    assert.equal(body.resolvedDate, T0);
    assert.equal(body.resolver, 'u2');
  });

  it('rejects a Resolved ticket without a resolver (Req 9.1)', async () => {
    const ctx = createContext();
    const result = await ctx.call(ev('POST /tickets', { json: { ...VALID_BODY, status: 'Resolved' } }));
    assertValidationFailed(result, ['resolver']);
    assert.equal(ctx.ddb.items().length, 0);
  });

  for (const [label, extra] of [
    ['absent', {}],
    ['null', { resolver: null }],
    ["''", { resolver: '' }],
  ]) {
    it(`stores a ${label} resolver as null (Req 9.8)`, async () => {
      const ctx = createContext();
      const { status, body } = await ctx.call(ev('POST /tickets', { json: { ...VALID_BODY, ...extra } }));
      assert.equal(status, 201);
      assert.equal(body.resolver, null);
      assert.equal(ctx.ddb.items()[0].resolver, null);
    });
  }

  it('keeps a valid resolver', async () => {
    const ctx = createContext();
    const { body } = await ctx.call(ev('POST /tickets', { json: { ...VALID_BODY, resolver: 'u3' } }));
    assert.equal(body.resolver, 'u3');
  });

  it('ignores id, createdDate, lastUpdatedDate, resolvedDate and unknown fields (Req 5.4)', async () => {
    const ctx = createContext();
    const { status, body } = await ctx.call(
      ev('POST /tickets', {
        json: {
          ...VALID_BODY,
          id: 'TCK-SHOULDBEIGNORED',
          createdDate: '1999-01-01T00:00:00.000Z',
          lastUpdatedDate: '1999-01-01T00:00:00.000Z',
          resolvedDate: '1999-01-01T00:00:00.000Z',
          version: 99,
          PK: 'TICKET#evil',
          foo: 'bar',
        },
      }),
    );
    assert.equal(status, 201);
    assert.equal(body.id, `TCK-${ctx.issued[0]}`);
    assert.equal(body.createdDate, T0);
    assert.equal(body.lastUpdatedDate, T0);
    assert.equal(body.resolvedDate, null);
    assert.deepEqual(Object.keys(body).sort(), TICKET_KEYS);
    const item = ctx.ddb.items()[0];
    assert.equal(item.PK, `TICKET#${body.id}`);
    assert.equal(item.version, 1);
    assert.equal('foo' in item, false);
  });

  it('ignores a client resolvedDate even when created as Resolved (Req 5.2, 5.4)', async () => {
    const ctx = createContext();
    const { body } = await ctx.call(
      ev('POST /tickets', {
        json: { ...VALID_BODY, status: 'Resolved', resolver: 'u2', resolvedDate: '1999-01-01T00:00:00.000Z' },
      }),
    );
    assert.equal(body.resolvedDate, T0);
  });

  it('returns 409 and keeps the original when the generated id already exists (Req 5.5)', async () => {
    const ctx = createContext({ newId: () => ulidPart(7) });
    const first = await ctx.call(ev('POST /tickets', { json: VALID_BODY }));
    assert.equal(first.status, 201);
    const second = await ctx.call(ev('POST /tickets', { json: { ...VALID_BODY, title: 'Other' } }));
    assert.equal(second.status, 409);
    assert.equal(typeof second.body.message, 'string');
    assert.equal(ctx.ddb.items().length, 1);
    assert.equal(ctx.ddb.items()[0].title, VALID_BODY.title);
  });

  it('reports every missing required field in the validation error shape (Req 9.4)', async () => {
    const ctx = createContext();
    const result = await ctx.call(ev('POST /tickets', { json: {} }));
    assertValidationFailed(result, ['category', 'creator', 'description', 'title']);
    assert.equal(messageFor(result.body, 'title'), 'Title is required.');
    assert.equal(messageFor(result.body, 'category'), 'Category is required.');
    assert.equal(ctx.ddb.calls.length, 0);
  });

  it('reports out-of-set category, creator and resolver with "<Label> is not a valid value." (Req 9.2)', async () => {
    const ctx = createContext();
    const result = await ctx.call(
      ev('POST /tickets', { json: { ...VALID_BODY, category: 'Bogus', creator: 'u9', resolver: 'u9' } }),
    );
    assertValidationFailed(result, ['category', 'creator', 'resolver']);
    assert.equal(messageFor(result.body, 'category'), 'Category is not a valid value.');
    assert.equal(messageFor(result.body, 'creator'), 'Creator is not a valid value.');
    assert.equal(messageFor(result.body, 'resolver'), 'Resolver is not a valid value.');
  });

  it('rejects out-of-set status and sla values', async () => {
    const ctx = createContext();
    const result = await ctx.call(ev('POST /tickets', { json: { ...VALID_BODY, status: 'Done', sla: 'Urgent' } }));
    assertValidationFailed(result, ['sla', 'status']);
  });

  it('rejects over-long title and description with the shared messages', async () => {
    const ctx = createContext();
    const result = await ctx.call(
      ev('POST /tickets', { json: { ...VALID_BODY, title: 'x'.repeat(101), description: 'y'.repeat(2001) } }),
    );
    assertValidationFailed(result, ['description', 'title']);
    assert.equal(messageFor(result.body, 'title'), 'Title must be at most 100 characters.');
    assert.equal(messageFor(result.body, 'description'), 'Description must be at most 2000 characters.');
  });
});

// ---------------------------------------------------------------------------------------------
// Request body parsing (POST and PUT)
// ---------------------------------------------------------------------------------------------

describe('request body parsing', () => {
  const BODY_MESSAGE = 'Request body must be a JSON object';
  const badBodies = [
    ['malformed JSON', '{"title": '],
    ['an empty string', ''],
    ['a JSON array', '[]'],
    ['a JSON array of objects', '[{"title":"x"}]'],
    ['JSON null', 'null'],
    ['a JSON number', '42'],
    ['a JSON string', '"text"'],
    ['a JSON boolean', 'true'],
  ];

  for (const routeKey of ['POST /tickets', 'PUT /tickets/{id}']) {
    const id = routeKey.includes('{id}') ? idFor(1) : undefined;

    for (const [label, raw] of badBodies) {
      it(`${routeKey}: ${label} -> 400 "${BODY_MESSAGE}" (Req 9.3)`, async () => {
        const ctx = createContext();
        await ctx.seed(1);
        const result = await ctx.call(ev(routeKey, { id, raw }));
        assertMessage(result, 400, BODY_MESSAGE);
        assert.equal(ctx.ddb.calls.length, 0);
      });
    }

    it(`${routeKey}: a missing body -> 400 "${BODY_MESSAGE}" (Req 9.3)`, async () => {
      const ctx = createContext();
      await ctx.seed(1);
      const result = await ctx.call(ev(routeKey, { id }));
      assertMessage(result, 400, BODY_MESSAGE);
      assert.equal(ctx.ddb.calls.length, 0);
    });

    it(`${routeKey}: a base64-encoded body that is not valid JSON -> 400`, async () => {
      const ctx = createContext();
      await ctx.seed(1);
      const result = await ctx.call(ev(routeKey, { id, raw: '[1,2', base64: true }));
      assertMessage(result, 400, BODY_MESSAGE);
    });
  }

  it('POST decodes a base64 body as UTF-8 when isBase64Encoded is true', async () => {
    const ctx = createContext();
    const title = 'Thẻ bị từ chối ✓';
    const result = await ctx.call(ev('POST /tickets', { json: { ...VALID_BODY, title }, base64: true }));
    assert.equal(result.status, 201);
    assert.equal(result.body.title, title);
    assert.equal(ctx.ddb.items()[0].title, title);
  });

  it('PUT decodes a base64 body when isBase64Encoded is true', async () => {
    const ctx = createContext();
    await ctx.seed(1);
    const result = await ctx.call(ev('PUT /tickets/{id}', { id: idFor(1), json: { title: 'Đã sửa' }, base64: true }));
    assert.equal(result.status, 200);
    assert.equal(result.body.title, 'Đã sửa');
  });

  it('does not decode a plain body when isBase64Encoded is false', async () => {
    const ctx = createContext();
    const text = Buffer.from(JSON.stringify(VALID_BODY)).toString('base64');
    const result = await ctx.call(ev('POST /tickets', { raw: text, base64: false }));
    assertMessage(result, 400, BODY_MESSAGE);
  });
});

// ---------------------------------------------------------------------------------------------
// GET /tickets
// ---------------------------------------------------------------------------------------------

describe('GET /tickets', () => {
  async function seedMany(ctx, count) {
    const tickets = [];
    for (let n = 1; n <= count; n += 1) tickets.push(await ctx.seed(n));
    return tickets;
  }

  it('returns an empty page on an empty table', async () => {
    const ctx = createContext();
    const result = await ctx.call(ev('GET /tickets'));
    assert.equal(result.status, 200);
    assert.deepEqual(result.body, { items: [], nextToken: null });
  });

  it('defaults limit to 20, newest first, with a nextToken when more exist (Req 4.1, 4.2)', async () => {
    const ctx = createContext();
    const tickets = await seedMany(ctx, 25);
    const result = await ctx.call(ev('GET /tickets'));
    assert.equal(result.status, 200);
    assert.equal(result.body.items.length, 20);
    assert.deepEqual(
      result.body.items.map((t) => t.id),
      tickets.slice(5).reverse().map((t) => t.id),
    );
    assert.equal(typeof result.body.nextToken, 'string');
    assert.deepEqual(Object.keys(result.body).sort(), ['items', 'nextToken']);
    for (const item of result.body.items) assert.deepEqual(Object.keys(item).sort(), TICKET_KEYS);
  });

  it('follows nextToken to the last page, where nextToken is null (Req 4.3, 4.4)', async () => {
    const ctx = createContext();
    const tickets = await seedMany(ctx, 25);
    const first = await ctx.call(ev('GET /tickets'));
    const second = await ctx.call(ev('GET /tickets', { query: { nextToken: first.body.nextToken } }));
    assert.equal(second.status, 200);
    assert.deepEqual(
      second.body.items.map((t) => t.id),
      tickets.slice(0, 5).reverse().map((t) => t.id),
    );
    assert.equal(second.body.nextToken, null);
  });

  it('honors limit 1 and limit 100 (Req 4.2)', async () => {
    const ctx = createContext();
    await seedMany(ctx, 25);
    const one = await ctx.call(ev('GET /tickets', { query: { limit: '1' } }));
    assert.equal(one.status, 200);
    assert.equal(one.body.items.length, 1);
    assert.equal(typeof one.body.nextToken, 'string');
    const hundred = await ctx.call(ev('GET /tickets', { query: { limit: '100' } }));
    assert.equal(hundred.status, 200);
    assert.equal(hundred.body.items.length, 25);
    assert.equal(hundred.body.nextToken, null);
  });

  it('honors an explicit limit smaller than the default', async () => {
    const ctx = createContext();
    await seedMany(ctx, 12);
    const result = await ctx.call(ev('GET /tickets', { query: { limit: '5' } }));
    assert.equal(result.body.items.length, 5);
    assert.equal(typeof result.body.nextToken, 'string');
  });

  for (const limit of ['0', '101', 'abc', '1.5', '-1', '10abc', '1e1', ' 5']) {
    it(`rejects limit=${JSON.stringify(limit)} with 400 on field limit and no DynamoDB call (Req 4.6)`, async () => {
      const ctx = createContext();
      await ctx.seed(1);
      const result = await ctx.call(ev('GET /tickets', { query: { limit } }));
      assert.equal(result.status, 400);
      assert.equal(typeof result.body.message, 'string');
      assert.deepEqual(fieldsOf(result.body), ['limit']);
      assert.equal(typeof result.body.errors[0].message, 'string');
      assert.equal(ctx.ddb.calls.length, 0);
    });
  }

  for (const nextToken of ['not-a-token!', 'e30', 'AAAA', Buffer.from('{"v":2,"k":"x"}').toString('base64url')]) {
    it(`rejects nextToken=${JSON.stringify(nextToken)} with 400 on field nextToken (Req 4.6)`, async () => {
      const ctx = createContext();
      await ctx.seed(1);
      const result = await ctx.call(ev('GET /tickets', { query: { nextToken } }));
      assert.equal(result.status, 400);
      assert.equal(typeof result.body.message, 'string');
      assert.deepEqual(fieldsOf(result.body), ['nextToken']);
      assert.equal(ctx.ddb.calls.length, 0);
    });
  }

  it('reports a bad limit and a good nextToken together as a limit error', async () => {
    const ctx = createContext();
    await seedMany(ctx, 3);
    const first = await ctx.call(ev('GET /tickets', { query: { limit: '1' } }));
    const result = await ctx.call(ev('GET /tickets', { query: { limit: '0', nextToken: first.body.nextToken } }));
    assert.equal(result.status, 400);
    assert.deepEqual(fieldsOf(result.body), ['limit']);
  });
});

// ---------------------------------------------------------------------------------------------
// GET /tickets/{id}
// ---------------------------------------------------------------------------------------------

describe('GET /tickets/{id}', () => {
  it('returns the ticket without storage attributes or version (Req 6.1, 2.6)', async () => {
    const ctx = createContext();
    const ticket = await ctx.seed(3, { status: 'Resolved', resolver: 'u2', resolvedDate: OLD });
    const result = await ctx.call(ev('GET /tickets/{id}', { id: ticket.id }));
    assert.equal(result.status, 200);
    assert.deepEqual(result.body, ticket);
  });

  it('returns 404 for a well-formed id that does not exist (Req 6.2)', async () => {
    const ctx = createContext();
    const result = await ctx.call(ev('GET /tickets/{id}', { id: idFor(99) }));
    assertNotFound(result);
  });
});

// ---------------------------------------------------------------------------------------------
// Malformed ids and unknown routes
// ---------------------------------------------------------------------------------------------

describe('malformed ids', () => {
  const malformed = [
    'abc',
    'TCK-123',
    '',
    'tck-01JABCDEFGHJKMNPQRSTVWXYZ0',
    `tck-${ulidPart(5)}`,
    `TCK-${ulidPart(31 + 32 * 31).toLowerCase()}`, // contains letters, so lowercasing changes it
    `TCK-${ulidPart(5)}0`, // 27 chars
    `TCK-${ulidPart(5).slice(1)}`, // 25 chars
    `TCK-${ulidPart(5).slice(0, 25)}I`,
    `TCK-${ulidPart(5).slice(0, 25)}L`,
    `TCK-${ulidPart(5).slice(0, 25)}O`,
    `TCK-${ulidPart(5).slice(0, 25)}U`,
    `${idFor(5)}\n`,
    `TICKET#${idFor(5)}`,
  ];

  for (const routeKey of ['GET /tickets/{id}', 'PUT /tickets/{id}', 'DELETE /tickets/{id}']) {
    for (const id of malformed) {
      it(`${routeKey} with id ${JSON.stringify(id)} -> 404 without a DynamoDB call (Req 6.2)`, async () => {
        const ctx = createContext();
        await ctx.seed(5);
        const result = await ctx.call(ev(routeKey, { id, json: routeKey.startsWith('PUT') ? { title: 'x' } : undefined }));
        assertNotFound(result);
        assert.equal(ctx.ddb.calls.length, 0);
      });
    }

    it(`${routeKey} without pathParameters -> 404 without a DynamoDB call`, async () => {
      const ctx = createContext();
      const event = ev(routeKey, { json: routeKey.startsWith('PUT') ? { title: 'x' } : undefined });
      assert.equal(event.pathParameters, undefined);
      const result = await ctx.call(event);
      assertNotFound(result);
      assert.equal(ctx.ddb.calls.length, 0);
    });
  }
});

describe('unknown routes (Req 3.2)', () => {
  for (const routeKey of [
    'GET /unknown',
    'PATCH /tickets/{id}',
    'DELETE /tickets',
    'PUT /tickets',
    'POST /tickets/{id}',
    'OPTIONS /tickets',
    '$default',
    '',
    undefined,
  ]) {
    it(`routeKey ${JSON.stringify(routeKey)} -> 404 without a DynamoDB call`, async () => {
      const ctx = createContext();
      const event = ev(routeKey, { id: idFor(1), json: VALID_BODY });
      const result = await ctx.call(event);
      assertNotFound(result);
      assert.equal(ctx.ddb.calls.length, 0);
    });
  }

  it('selects the operation from routeKey, not from rawPath', async () => {
    const ctx = createContext();
    const event = ev('GET /tickets');
    event.rawPath = '/dev/tickets/whatever';
    event.requestContext.http.method = 'DELETE';
    const result = await ctx.call(event);
    assert.equal(result.status, 200);
  });
});

// ---------------------------------------------------------------------------------------------
// PUT /tickets/{id}
// ---------------------------------------------------------------------------------------------

describe('PUT /tickets/{id}', () => {
  const put = (id, json) => ev('PUT /tickets/{id}', { id, json });

  it('applies editable fields, bumps lastUpdatedDate and version (Req 7.1, 2.7)', async () => {
    const ctx = createContext();
    const ticket = await ctx.seed(1);
    ctx.clock.value = T1;
    const result = await ctx.call(
      put(ticket.id, {
        title: 'Updated title',
        description: 'Updated description',
        category: 'Payments & Transfers',
        sla: 'Critical',
        status: 'In Progress',
        resolver: 'u3',
      }),
    );
    assert.equal(result.status, 200);
    assert.deepEqual(result.body, {
      ...ticket,
      title: 'Updated title',
      description: 'Updated description',
      category: 'Payments & Transfers',
      sla: 'Critical',
      status: 'In Progress',
      resolver: 'u3',
      lastUpdatedDate: T1,
      resolvedDate: null,
    });
    assert.equal(ctx.stored(ticket.id).version, 2);
    assert.equal(ctx.stored(ticket.id).GSI1SK, `${ticket.createdDate}#${ticket.id}`);
  });

  it('keeps fields that are absent from the body', async () => {
    const ctx = createContext();
    const ticket = await ctx.seed(1, { sla: 'High', resolver: 'u4' });
    ctx.clock.value = T1;
    const result = await ctx.call(put(ticket.id, { title: 'Only title' }));
    assert.equal(result.status, 200);
    assert.deepEqual(result.body, { ...ticket, title: 'Only title', lastUpdatedDate: T1 });
  });

  it('ignores id, creator, createdDate, lastUpdatedDate, resolvedDate and unknown fields (Req 7.1, 7.2)', async () => {
    const ctx = createContext();
    const ticket = await ctx.seed(1, { status: 'Resolved', resolver: 'u2', resolvedDate: OLD });
    ctx.clock.value = T1;
    const result = await ctx.call(
      put(ticket.id, {
        title: 'Changed',
        id: idFor(77),
        creator: 'u5',
        createdDate: '1999-01-01T00:00:00.000Z',
        lastUpdatedDate: '1999-01-01T00:00:00.000Z',
        resolvedDate: '1999-01-01T00:00:00.000Z',
        version: 50,
        PK: 'TICKET#evil',
        foo: 'bar',
      }),
    );
    assert.equal(result.status, 200);
    assert.deepEqual(result.body, { ...ticket, title: 'Changed', lastUpdatedDate: T1 });
    assert.equal(ctx.ddb.items().length, 1);
    const item = ctx.stored(ticket.id);
    assert.equal(item.PK, `TICKET#${ticket.id}`);
    assert.equal(item.version, 2);
    assert.equal('foo' in item, false);
  });

  it('allows any status to any other status (Req 7.3)', async () => {
    const ctx = createContext();
    const ticket = await ctx.seed(1, { status: 'Closed', resolvedDate: OLD, resolver: 'u2' });
    for (const status of ['Open', 'Closed', 'In Progress', 'Resolved', 'Open']) {
      const result = await ctx.call(put(ticket.id, { status }));
      assert.equal(result.status, 200);
      assert.equal(result.body.status, status);
    }
  });

  // 4x4 status transition table for resolvedDate (Req 7.4, 7.5, 7.9).
  const seedVariants = {
    Open: [null],
    'In Progress': [null],
    Resolved: [OLD, null],
    Closed: [OLD, null],
  };
  for (const from of STATUSES) {
    for (const existing of seedVariants[from]) {
      for (const to of STATUSES) {
        let expected;
        if (to === 'Open' || to === 'In Progress') expected = null;
        else if (to === 'Closed') expected = existing;
        else expected = from === 'Resolved' && existing !== null ? existing : T1;

        it(`${from} (resolvedDate ${existing === null ? 'null' : 'set'}) -> ${to}: resolvedDate ${expected === null ? 'null' : expected === existing ? 'unchanged' : 'now'}`, async () => {
          const ctx = createContext();
          const ticket = await ctx.seed(1, { status: from, resolvedDate: existing, resolver: 'u2' });
          ctx.clock.value = T1;
          const result = await ctx.call(put(ticket.id, { status: to }));
          assert.equal(result.status, 200);
          assert.equal(result.body.status, to);
          assert.equal(result.body.resolvedDate, expected);
          assert.equal(result.body.lastUpdatedDate, T1);
          assert.equal(ctx.stored(ticket.id).resolvedDate, expected);
        });
      }
    }
  }

  it('keeps resolvedDate when a Resolved ticket is edited without a status change (Req 7.4)', async () => {
    const ctx = createContext();
    const ticket = await ctx.seed(1, { status: 'Resolved', resolver: 'u2', resolvedDate: OLD });
    ctx.clock.value = T1;
    const result = await ctx.call(put(ticket.id, { title: 'Edited after resolution' }));
    assert.equal(result.body.resolvedDate, OLD);
  });

  it('sets resolvedDate when resolving with a resolver in the same request (Req 7.4)', async () => {
    const ctx = createContext();
    const ticket = await ctx.seed(1);
    ctx.clock.value = T1;
    const result = await ctx.call(put(ticket.id, { status: 'Resolved', resolver: 'u2' }));
    assert.equal(result.status, 200);
    assert.equal(result.body.resolver, 'u2');
    assert.equal(result.body.resolvedDate, T1);
  });

  it('validates the merged ticket: Resolved without a resolver -> 400 on resolver (Req 9.5)', async () => {
    const ctx = createContext();
    const ticket = await ctx.seed(1);
    const before = ctx.ddb.items();
    const result = await ctx.call(put(ticket.id, { status: 'Resolved' }));
    assertValidationFailed(result, ['resolver']);
    assert.equal(messageFor(result.body, 'resolver'), 'Resolver is required when status is Resolved.');
    assert.deepEqual(ctx.ddb.items(), before);
    assert.ok(!ctx.ddb.calls.some((c) => c.name === 'PutCommand'));
  });

  it('validates the merged ticket: clearing the resolver of a Resolved ticket -> 400 (Req 9.5, 9.8)', async () => {
    for (const resolver of [null, '']) {
      const ctx = createContext();
      const ticket = await ctx.seed(1, { status: 'Resolved', resolver: 'u2', resolvedDate: OLD });
      const result = await ctx.call(put(ticket.id, { resolver }));
      assertValidationFailed(result, ['resolver']);
    }
  });

  it('uses the stored resolver when only status changes to Resolved (Req 9.5)', async () => {
    const ctx = createContext();
    const ticket = await ctx.seed(1, { resolver: 'u4' });
    ctx.clock.value = T1;
    const result = await ctx.call(put(ticket.id, { status: 'Resolved' }));
    assert.equal(result.status, 200);
    assert.equal(result.body.resolver, 'u4');
  });

  for (const resolver of [null, '']) {
    it(`stores resolver ${JSON.stringify(resolver)} as null (Req 9.8)`, async () => {
      const ctx = createContext();
      const ticket = await ctx.seed(1, { resolver: 'u3' });
      ctx.clock.value = T1;
      const result = await ctx.call(put(ticket.id, { resolver }));
      assert.equal(result.status, 200);
      assert.equal(result.body.resolver, null);
      assert.equal(ctx.stored(ticket.id).resolver, null);
    });
  }

  it('reports invalid values with the shared messages and leaves the ticket unchanged', async () => {
    const ctx = createContext();
    const ticket = await ctx.seed(1);
    const before = ctx.ddb.items();
    const result = await ctx.call(
      put(ticket.id, { title: '', description: 'z'.repeat(2001), category: 'Bogus', resolver: 'u9' }),
    );
    assertValidationFailed(result, ['category', 'description', 'resolver', 'title']);
    assert.equal(messageFor(result.body, 'title'), 'Title is required.');
    assert.equal(messageFor(result.body, 'category'), 'Category is not a valid value.');
    assert.deepEqual(ctx.ddb.items(), before);
  });

  for (const field of ['sla', 'status']) {
    for (const value of [null, '']) {
      it(`rejects an explicit ${field}: ${JSON.stringify(value)} with 400 on ${field} (Req 9.7)`, async () => {
        const ctx = createContext();
        const ticket = await ctx.seed(1);
        const before = ctx.ddb.items();
        const result = await ctx.call(put(ticket.id, { [field]: value }));
        assertValidationFailed(result, [field]);
        assert.equal(messageFor(result.body, field), field === 'sla' ? 'SLA is not a valid value.' : 'Status is not a valid value.');
        assert.deepEqual(ctx.ddb.items(), before);
      });
    }
  }

  it('rejects an out-of-set sla or status', async () => {
    const ctx = createContext();
    const ticket = await ctx.seed(1);
    assertValidationFailed(await ctx.call(put(ticket.id, { sla: 'Urgent', status: 'Done' })), ['sla', 'status']);
  });

  it('returns 404 for a well-formed id that does not exist (Req 7.6)', async () => {
    const ctx = createContext();
    const result = await ctx.call(put(idFor(99), { title: 'x' }));
    assertNotFound(result);
    assert.ok(!ctx.ddb.calls.some((c) => c.name === 'PutCommand'));
    assert.equal(ctx.ddb.items().length, 0);
  });

  for (const [label, body] of [
    ['{}', {}],
    ['only unknown fields', { foo: 'bar', baz: 1 }],
    ['only immutable fields', { id: idFor(2), creator: 'u2', createdDate: OLD, lastUpdatedDate: OLD, resolvedDate: OLD }],
    ['only storage attributes', { version: 5, PK: 'x', entityType: 'Other' }],
  ]) {
    it(`${label} -> 400 "No editable fields provided", no DynamoDB call, lastUpdatedDate unchanged (Req 7.10)`, async () => {
      const ctx = createContext();
      const ticket = await ctx.seed(1);
      const before = ctx.ddb.items();
      ctx.clock.value = T1;
      const result = await ctx.call(put(ticket.id, body));
      assertMessage(result, 400, 'No editable fields provided');
      assert.equal(ctx.ddb.calls.length, 0);
      assert.deepEqual(ctx.ddb.items(), before);
      assert.equal(ctx.stored(ticket.id).lastUpdatedDate, ticket.lastUpdatedDate);
    });
  }

  it('answers an empty update with 400 even when the ticket does not exist (no read, Req 7.10)', async () => {
    const ctx = createContext();
    const result = await ctx.call(put(idFor(99), {}));
    assertMessage(result, 400, 'No editable fields provided');
    assert.equal(ctx.ddb.calls.length, 0);
  });

  it('applies two sequential updates in order; the later fields win (Req 7.8)', async () => {
    const ctx = createContext();
    const ticket = await ctx.seed(1);

    ctx.clock.value = T1;
    const first = await ctx.call(put(ticket.id, { title: 'First', description: 'First description', sla: 'High' }));
    assert.equal(first.status, 200);

    ctx.clock.value = T2;
    const second = await ctx.call(put(ticket.id, { title: 'Second', sla: 'Critical', category: 'Accounts' }));
    assert.equal(second.status, 200);

    assert.deepEqual(second.body, {
      ...ticket,
      title: 'Second',
      description: 'First description',
      sla: 'Critical',
      category: 'Accounts',
      lastUpdatedDate: T2,
    });
    const item = ctx.stored(ticket.id);
    assert.equal(item.version, 3);
    assert.equal(item.title, 'Second');
    const fetched = await ctx.call(ev('GET /tickets/{id}', { id: ticket.id }));
    assert.deepEqual(fetched.body, second.body);
  });

  it('returns 409 and does not apply the update when another write lands between read and write (Req 7.7)', async () => {
    const ctx = createContext();
    const ticket = await ctx.seed(1);
    const other = createRepository({ client: ctx.ddb.client, tableName: TABLE, commands: ctx.ddb.commands });
    let fired = false;
    ctx.ddb.hooks.beforeSend = async (name) => {
      if (name === 'PutCommand' && !fired) {
        fired = true;
        await other.replace({ ...ticket, title: 'Concurrent write' }, 1);
      }
    };

    ctx.clock.value = T1;
    const result = await ctx.call(put(ticket.id, { title: 'My update', sla: 'High' }));
    assert.equal(result.status, 409);
    assert.equal(typeof result.body.message, 'string');
    assert.ok(result.body.message.length > 0);
    assert.equal(fired, true);
    const item = ctx.stored(ticket.id);
    assert.equal(item.title, 'Concurrent write');
    assert.equal(item.sla, 'Low');
    assert.equal(item.version, 2);
  });

  it('returns 404 when the ticket is deleted between read and write (Req 7.6)', async () => {
    const ctx = createContext();
    const ticket = await ctx.seed(1);
    const other = createRepository({ client: ctx.ddb.client, tableName: TABLE, commands: ctx.ddb.commands });
    let fired = false;
    ctx.ddb.hooks.beforeSend = async (name) => {
      if (name === 'PutCommand' && !fired) {
        fired = true;
        await other.delete(ticket.id);
      }
    };

    const result = await ctx.call(put(ticket.id, { title: 'Too late' }));
    assertNotFound(result);
    assert.equal(ctx.ddb.items().length, 0);
  });
});

// ---------------------------------------------------------------------------------------------
// DELETE /tickets/{id}
// ---------------------------------------------------------------------------------------------

describe('DELETE /tickets/{id}', () => {
  for (const status of STATUSES) {
    it(`deletes a ${status} ticket: 204 with no body (Req 8.1)`, async () => {
      const ctx = createContext();
      const ticket = await ctx.seed(1, {
        status,
        resolver: status === 'Resolved' ? 'u2' : null,
        resolvedDate: status === 'Resolved' ? OLD : null,
      });
      await ctx.seed(2);
      const result = await ctx.call(ev('DELETE /tickets/{id}', { id: ticket.id }));
      assert.equal(result.status, 204);
      assert.equal(result.body, undefined);
      assert.deepEqual(
        ctx.ddb.items().map((i) => i.id),
        [idFor(2)],
      );
    });
  }

  it('a deleted ticket is gone from GET (Req 8.1)', async () => {
    const ctx = createContext();
    const ticket = await ctx.seed(1);
    await ctx.call(ev('DELETE /tickets/{id}', { id: ticket.id }));
    assertNotFound(await ctx.call(ev('GET /tickets/{id}', { id: ticket.id })));
  });

  it('returns 404 for a well-formed id that does not exist (Req 8.2)', async () => {
    const ctx = createContext();
    await ctx.seed(1);
    const result = await ctx.call(ev('DELETE /tickets/{id}', { id: idFor(99) }));
    assertNotFound(result);
    assert.equal(ctx.ddb.items().length, 1);
  });

  it('returns 404 when deleting the same ticket twice (Req 8.2)', async () => {
    const ctx = createContext();
    const ticket = await ctx.seed(1);
    assert.equal((await ctx.call(ev('DELETE /tickets/{id}', { id: ticket.id }))).status, 204);
    assertNotFound(await ctx.call(ev('DELETE /tickets/{id}', { id: ticket.id })));
  });
});

// ---------------------------------------------------------------------------------------------
// 500: unexpected errors (Req 3.5)
// ---------------------------------------------------------------------------------------------

describe('unexpected errors', () => {
  const SECRET = 'secret-table-arn:aws:dynamodb stack-trace-detail';
  const brokenRepo = {
    get: async () => {
      throw new Error(SECRET);
    },
    put: async () => {
      throw new Error(SECRET);
    },
    replace: async () => {
      throw new Error(SECRET);
    },
    delete: async () => {
      throw new Error(SECRET);
    },
    list: async () => {
      throw new Error(SECRET);
    },
  };

  const events = [
    ['GET /tickets', ev('GET /tickets')],
    ['POST /tickets', ev('POST /tickets', { json: VALID_BODY })],
    ['GET /tickets/{id}', ev('GET /tickets/{id}', { id: idFor(1) })],
    ['PUT /tickets/{id}', ev('PUT /tickets/{id}', { id: idFor(1), json: { title: 'x' } })],
    ['DELETE /tickets/{id}', ev('DELETE /tickets/{id}', { id: idFor(1) })],
  ];

  for (const [name, event] of events) {
    it(`${name}: a throwing repository -> 500 {message: "Internal server error"} and a logged error`, async (t) => {
      const logged = t.mock.method(console, 'error', () => {});
      const res = await route(event, { repo: brokenRepo, now: () => T0, newId: () => ulidPart(1) });
      const body = checkEnvelope(res);
      assert.equal(res.statusCode, 500);
      assert.deepEqual(body, { message: 'Internal server error' });
      assert.ok(!res.body.includes('secret'));
      assert.ok(logged.mock.callCount() >= 1);
    });
  }

  it('a non-conditional DynamoDB failure -> 500 with no internal details', async (t) => {
    const logged = t.mock.method(console, 'error', () => {});
    const ctx = createContext();
    const ticket = await ctx.seed(1);
    ctx.ddb.hooks.beforeSend = async () => {
      const err = new Error('Throughput exceeds the current capacity of your table');
      err.name = 'ProvisionedThroughputExceededException';
      throw err;
    };
    for (const event of [
      ev('GET /tickets'),
      ev('GET /tickets/{id}', { id: ticket.id }),
      ev('PUT /tickets/{id}', { id: ticket.id, json: { title: 'x' } }),
      ev('DELETE /tickets/{id}', { id: ticket.id }),
      ev('POST /tickets', { json: VALID_BODY }),
    ]) {
      const result = await ctx.call(event);
      assert.equal(result.status, 500);
      assert.deepEqual(result.body, { message: 'Internal server error' });
    }
    assert.ok(logged.mock.callCount() >= 5);
  });

  it('a throwing now() or newId() -> 500', async (t) => {
    t.mock.method(console, 'error', () => {});
    const ctx = createContext();
    const res = await route(ev('POST /tickets', { json: VALID_BODY }), {
      ...ctx.deps,
      newId: () => {
        throw new Error('entropy source failed');
      },
    });
    assert.equal(res.statusCode, 500);
    assert.deepEqual(checkEnvelope(res), { message: 'Internal server error' });
  });
});

// ---------------------------------------------------------------------------------------------
// Response envelope
// ---------------------------------------------------------------------------------------------

describe('response envelope (Req 2.6, 10.4)', () => {
  it('every status uses content-type application/json except 204, and sets no CORS headers', async () => {
    const ctx = createContext();
    const ticket = await ctx.seed(500); // distinct from the ids newId() issues (1, 2, ...)
    const results = [
      await ctx.call(ev('GET /tickets')), // 200
      await ctx.call(ev('POST /tickets', { json: VALID_BODY })), // 201
      await ctx.call(ev('POST /tickets', { json: {} })), // 400
      await ctx.call(ev('GET /tickets/{id}', { id: idFor(99) })), // 404
      await ctx.call(ev('DELETE /tickets/{id}', { id: ticket.id })), // 204
      await ctx.call(ev('GET /nothing')), // 404 unknown route
    ];
    assert.deepEqual(
      results.map((r) => r.status),
      [200, 201, 400, 404, 204, 404],
    );
    for (const { res } of results) {
      assert.deepEqual(
        Object.keys(res.headers).filter((h) => h.toLowerCase().startsWith('access-control-')),
        [],
      );
    }
  });

  it('never leaks version or key attributes in create, update, get and list responses', async () => {
    const ctx = createContext();
    const created = await ctx.call(ev('POST /tickets', { json: VALID_BODY }));
    ctx.clock.value = T1;
    const updated = await ctx.call(ev('PUT /tickets/{id}', { id: created.body.id, json: { title: 'Changed' } }));
    const fetched = await ctx.call(ev('GET /tickets/{id}', { id: created.body.id }));
    const listed = await ctx.call(ev('GET /tickets'));
    for (const { body } of [created, updated, fetched]) {
      assert.deepEqual(Object.keys(body).sort(), TICKET_KEYS);
    }
    for (const item of listed.body.items) assert.deepEqual(Object.keys(item).sort(), TICKET_KEYS);
    // The stored item does carry them; only the API hides them.
    assert.equal(ctx.stored(created.body.id).version, 2);
  });
});
