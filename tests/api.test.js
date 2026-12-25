// Tests for the fetch-based Api_Client (js/api.js). Run with: node --test tests/
//
// globalThis.fetch is replaced with a stub in every test and restored afterwards, so no
// network access happens. Rejections are checked by shape
// (name, status, message, errors) instead of instanceof.

import { test, describe, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';

import {
  listTickets,
  getTicket,
  createTicket,
  updateTicket,
  deleteTicket,
} from '../js/api.js';
import { API_BASE_URL } from '../js/config.js';

const UNREACHABLE_MESSAGE = 'Cannot reach the ticket service. Check your connection and try again.';

const TICKET = {
  id: 'TCK-01JABCDEFGHJKMNPQRSTVWXYZ0',
  title: 'Card declined abroad',
  description: 'Customer card was declined at an overseas merchant.',
  category: 'Cards',
  sla: 'Low',
  status: 'Open',
  creator: 'u1',
  resolver: null,
  createdDate: '2025-03-01T10:00:00.000Z',
  lastUpdatedDate: '2025-03-01T10:00:00.000Z',
  resolvedDate: null,
};

const INPUT = {
  title: 'Card declined abroad',
  description: 'Customer card was declined at an overseas merchant.',
  category: 'Cards',
  creator: 'u1',
};

const jsonResponse = (status, body, statusText = '') =>
  new Response(JSON.stringify(body), {
    status,
    statusText,
    headers: { 'content-type': 'application/json' },
  });

let originalFetch;
let calls;

/** Installs a fetch stub that records each call and answers with `responder(url, init)`. */
function stubFetch(responder) {
  calls = [];
  globalThis.fetch = async (url, init = {}) => {
    calls.push({ url: String(url), init });
    return responder(String(url), init);
  };
}

const lastCall = () => calls[calls.length - 1];
const headersOf = (call) => new Headers(call.init.headers ?? {});

/** Runs `fn`, expects a rejection, and returns the thrown error. */
async function rejection(fn) {
  try {
    await fn();
  } catch (err) {
    return err;
  }
  assert.fail('expected the promise to reject');
}

beforeEach(() => {
  originalFetch = globalThis.fetch;
  calls = [];
});

afterEach(() => {
  globalThis.fetch = originalFetch;
});

describe('config', () => {
  test('API_BASE_URL is a non-empty string without a trailing slash', () => {
    assert.equal(typeof API_BASE_URL, 'string');
    assert.ok(API_BASE_URL.length > 0);
    assert.ok(!API_BASE_URL.endsWith('/'));
  });
});

describe('listTickets', () => {
  test('sends GET /tickets with the limit query param, no body and no content-type', async () => {
    stubFetch(() => jsonResponse(200, { items: [TICKET], nextToken: null }));

    await listTickets({ limit: 20 });

    assert.equal(calls.length, 1);
    const url = new URL(lastCall().url);
    // URL parsing lowercases the host, so compare against the parsed base URL.
    assert.equal(`${url.origin}${url.pathname}`, `${new URL(API_BASE_URL).origin}${new URL(API_BASE_URL).pathname}/tickets`);
    assert.equal(url.searchParams.get('limit'), '20');
    assert.equal(lastCall().init.method, 'GET');
    assert.equal(lastCall().init.body, undefined);
    assert.equal(headersOf(lastCall()).has('content-type'), false);
  });

  test('returns the parsed { items, nextToken } body', async () => {
    const body = { items: [TICKET], nextToken: 'abc' };
    stubFetch(() => jsonResponse(200, body));

    assert.deepEqual(await listTickets({ limit: 20 }), body);
  });

  test('omits nextToken when it is null', async () => {
    stubFetch(() => jsonResponse(200, { items: [], nextToken: null }));

    await listTickets({ limit: 20, nextToken: null });

    const url = new URL(lastCall().url);
    assert.equal(url.searchParams.has('nextToken'), false);
    assert.ok(!lastCall().url.includes('nextToken'));
  });

  test('omits nextToken when it is undefined', async () => {
    stubFetch(() => jsonResponse(200, { items: [], nextToken: null }));

    await listTickets({ limit: 20 });

    assert.ok(!lastCall().url.includes('nextToken'));
  });

  test('URL-encodes nextToken when present', async () => {
    stubFetch(() => jsonResponse(200, { items: [], nextToken: null }));
    const token = 'eyJ2IjoxfQ+/=&x y#z';

    await listTickets({ limit: 5, nextToken: token });

    // Reserved characters must not appear raw in the query string.
    const query = lastCall().url.split('?')[1];
    assert.ok(!query.includes('#') && !query.includes(' '));
    assert.equal(query.split('&').length, 2, 'only limit and nextToken params');
    const url = new URL(lastCall().url);
    assert.equal(url.searchParams.get('nextToken'), token);
    assert.equal(url.searchParams.get('limit'), '5');
    assert.equal(url.hash, '');
  });

  test('passes through a URL-safe token unchanged', async () => {
    stubFetch(() => jsonResponse(200, { items: [], nextToken: null }));
    const token = 'eyJ2IjoxLCJrIjoiMjAyNS0wMy0wMVQxMDowMDowMC4wMDBaI1RDSy0wMSJ9';

    await listTickets({ limit: 20, nextToken: token });

    assert.equal(new URL(lastCall().url).searchParams.get('nextToken'), token);
  });
});

describe('getTicket', () => {
  test('sends GET /tickets/{id} with no body and no content-type', async () => {
    stubFetch(() => jsonResponse(200, TICKET));

    const result = await getTicket(TICKET.id);

    assert.deepEqual(result, TICKET);
    assert.equal(lastCall().url, `${API_BASE_URL}/tickets/${TICKET.id}`);
    assert.equal(lastCall().init.method, 'GET');
    assert.equal(lastCall().init.body, undefined);
    assert.equal(headersOf(lastCall()).has('content-type'), false);
  });

  test('URL-encodes the id with encodeURIComponent', async () => {
    stubFetch(() => jsonResponse(200, TICKET));
    const id = 'a b/c?d#e%f';

    await getTicket(id);

    assert.equal(lastCall().url, `${API_BASE_URL}/tickets/${encodeURIComponent(id)}`);
  });
});

describe('createTicket', () => {
  test('sends POST /tickets with a JSON body and content-type: application/json', async () => {
    stubFetch(() => jsonResponse(201, TICKET));

    await createTicket(INPUT);

    assert.equal(lastCall().url, `${API_BASE_URL}/tickets`);
    assert.equal(lastCall().init.method, 'POST');
    assert.equal(headersOf(lastCall()).get('content-type'), 'application/json');
    assert.deepEqual(JSON.parse(lastCall().init.body), INPUT);
  });

  test('resolves with the parsed ticket on 201', async () => {
    stubFetch(() => jsonResponse(201, TICKET));

    assert.deepEqual(await createTicket(INPUT), TICKET);
  });
});

describe('updateTicket', () => {
  test('sends PUT /tickets/{id} with a JSON body and content-type: application/json', async () => {
    stubFetch(() => jsonResponse(200, TICKET));
    const patch = { title: 'New title', status: 'Resolved' };

    const result = await updateTicket(TICKET.id, patch);

    assert.deepEqual(result, TICKET);
    assert.equal(lastCall().url, `${API_BASE_URL}/tickets/${TICKET.id}`);
    assert.equal(lastCall().init.method, 'PUT');
    assert.equal(headersOf(lastCall()).get('content-type'), 'application/json');
    assert.deepEqual(JSON.parse(lastCall().init.body), patch);
  });

  test('URL-encodes the id with encodeURIComponent', async () => {
    stubFetch(() => jsonResponse(200, TICKET));
    const id = 'x/y z?q#h';

    await updateTicket(id, { title: 'T' });

    assert.equal(lastCall().url, `${API_BASE_URL}/tickets/${encodeURIComponent(id)}`);
  });
});

describe('deleteTicket', () => {
  test('sends DELETE /tickets/{id} with no body and no content-type', async () => {
    stubFetch(() => new Response(null, { status: 204 }));

    await deleteTicket(TICKET.id);

    assert.equal(lastCall().url, `${API_BASE_URL}/tickets/${TICKET.id}`);
    assert.equal(lastCall().init.method, 'DELETE');
    assert.equal(lastCall().init.body, undefined);
    assert.equal(headersOf(lastCall()).has('content-type'), false);
  });

  test('resolves with undefined on 204', async () => {
    stubFetch(() => new Response(null, { status: 204 }));

    assert.equal(await deleteTicket(TICKET.id), undefined);
  });

  test('URL-encodes the id with encodeURIComponent', async () => {
    stubFetch(() => new Response(null, { status: 204 }));
    const id = 'p/q r?s#t';

    await deleteTicket(id);

    assert.equal(lastCall().url, `${API_BASE_URL}/tickets/${encodeURIComponent(id)}`);
  });
});

describe('error responses', () => {
  test('400 rejects with ApiError keeping status, message and errors[]', async () => {
    const errors = [
      { field: 'title', message: 'Title is required.' },
      { field: 'category', message: 'Category is required.' },
    ];
    stubFetch(() => jsonResponse(400, { message: 'Validation failed', errors }, 'Bad Request'));

    const err = await rejection(() => createTicket({}));

    assert.equal(err.name, 'ApiError');
    assert.ok(err instanceof Error);
    assert.equal(err.status, 400);
    assert.equal(err.message, 'Validation failed');
    assert.deepEqual(err.errors, errors);
  });

  test('400 without errors[] leaves errors undefined', async () => {
    stubFetch(() => jsonResponse(400, { message: 'Request body must be a JSON object' }, 'Bad Request'));

    const err = await rejection(() => createTicket({}));

    assert.equal(err.status, 400);
    assert.equal(err.message, 'Request body must be a JSON object');
    assert.equal(err.errors, undefined);
  });

  test('404 keeps status and the server message', async () => {
    stubFetch(() => jsonResponse(404, { message: `Ticket ${TICKET.id} not found` }, 'Not Found'));

    const err = await rejection(() => getTicket(TICKET.id));

    assert.equal(err.name, 'ApiError');
    assert.equal(err.status, 404);
    assert.equal(err.message, `Ticket ${TICKET.id} not found`);
  });

  test('409 keeps status and the server message', async () => {
    stubFetch(() => jsonResponse(409, { message: 'Ticket was modified concurrently' }, 'Conflict'));

    const err = await rejection(() => updateTicket(TICKET.id, { title: 'T' }));

    assert.equal(err.name, 'ApiError');
    assert.equal(err.status, 409);
    assert.equal(err.message, 'Ticket was modified concurrently');
  });

  test('error from listTickets and deleteTicket also rejects with ApiError', async () => {
    stubFetch(() => jsonResponse(404, { message: 'nope' }, 'Not Found'));

    const del = await rejection(() => deleteTicket(TICKET.id));
    assert.equal(del.status, 404);

    stubFetch(() => jsonResponse(400, { message: 'Invalid limit', errors: [{ field: 'limit', message: 'bad' }] }));
    const list = await rejection(() => listTickets({ limit: 0 }));
    assert.equal(list.status, 400);
    assert.deepEqual(list.errors, [{ field: 'limit', message: 'bad' }]);
  });

  test('non-JSON error body falls back to statusText', async () => {
    stubFetch(
      () => new Response('<html>Bad gateway</html>', {
        status: 502,
        statusText: 'Bad Gateway',
        headers: { 'content-type': 'text/html' },
      }),
    );

    const err = await rejection(() => getTicket(TICKET.id));

    assert.equal(err.name, 'ApiError');
    assert.equal(err.status, 502);
    assert.equal(err.message, 'Bad Gateway');
    assert.equal(err.errors, undefined);
  });

  test('empty error body (e.g. 429) falls back to statusText', async () => {
    stubFetch(() => new Response(null, { status: 429, statusText: 'Too Many Requests' }));

    const err = await rejection(() => listTickets({ limit: 20 }));

    assert.equal(err.status, 429);
    assert.equal(err.message, 'Too Many Requests');
  });

  test('JSON error body without a message falls back to statusText', async () => {
    stubFetch(() => jsonResponse(500, {}, 'Internal Server Error'));

    const err = await rejection(() => getTicket(TICKET.id));

    assert.equal(err.status, 500);
    assert.equal(err.message, 'Internal Server Error');
  });
});

describe('network failure', () => {
  const failing = () => {
    calls = [];
    globalThis.fetch = async (url, init = {}) => {
      calls.push({ url: String(url), init });
      throw new TypeError('fetch failed');
    };
  };

  test('fetch rejection becomes ApiError with status 0 and the unreachable message', async () => {
    failing();

    const err = await rejection(() => listTickets({ limit: 20 }));

    assert.equal(err.name, 'ApiError');
    assert.ok(err instanceof Error);
    assert.equal(err.status, 0);
    assert.equal(err.message, UNREACHABLE_MESSAGE);
    assert.equal(err.errors, undefined);
  });

  test('applies to every export', async () => {
    failing();

    for (const call of [
      () => getTicket(TICKET.id),
      () => createTicket(INPUT),
      () => updateTicket(TICKET.id, { title: 'T' }),
      () => deleteTicket(TICKET.id),
    ]) {
      const err = await rejection(call);
      assert.equal(err.status, 0);
      assert.equal(err.message, UNREACHABLE_MESSAGE);
    }
  });
});
