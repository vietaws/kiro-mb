// HTTP mapping for the Ticket_Function: routeKey dispatch, request parsing and response
// building. `route(event, deps)` takes an API Gateway HTTP API payload 2.0 event and
// `deps = { repo, now, newId }`, and returns `{ statusCode, headers, body }`.
// No Access-Control-* headers are set: API Gateway owns CORS.
import { HttpError } from './errors.mjs';
import * as service from './service.mjs';

const DEFAULT_LIMIT = 20;
const MIN_LIMIT = 1;
const MAX_LIMIT = 100;
const ID_PATTERN = /^TCK-[0-9A-HJKMNP-TV-Z]{26}$/;
const DIGITS = /^\d+$/;

const JSON_HEADERS = Object.freeze({ 'content-type': 'application/json' });

function json(statusCode, payload) {
  return { statusCode, headers: { ...JSON_HEADERS }, body: JSON.stringify(payload) };
}

function noContent() {
  return { statusCode: 204, headers: {} };
}

function errorResponse(err) {
  if (err instanceof HttpError) {
    const payload = { message: err.message };
    if (err.errors !== undefined) payload.errors = err.errors;
    return json(err.status, payload);
  }
  console.error('Unhandled error', err);
  return json(500, { message: 'Internal server error' });
}

// Returns the id path parameter when well formed; otherwise 404 (no DynamoDB call).
function parseId(event) {
  const id = event.pathParameters?.id;
  if (typeof id !== 'string' || !ID_PATTERN.test(id)) throw new HttpError(404, 'Ticket not found');
  return id;
}

function parseBody(event) {
  const invalid = () => new HttpError(400, 'Request body must be a JSON object');
  const raw = event.body;
  if (typeof raw !== 'string') throw invalid();
  const text = event.isBase64Encoded ? Buffer.from(raw, 'base64').toString('utf8') : raw;
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw invalid();
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) throw invalid();
  return parsed;
}

function parseLimit(query) {
  const raw = query.limit;
  if (raw === undefined) return DEFAULT_LIMIT;
  const limit = typeof raw === 'string' && DIGITS.test(raw) ? Number(raw) : NaN;
  if (!(limit >= MIN_LIMIT && limit <= MAX_LIMIT)) {
    throw new HttpError(400, 'Invalid limit', [
      { field: 'limit', message: `limit must be an integer between ${MIN_LIMIT} and ${MAX_LIMIT}.` },
    ]);
  }
  return limit;
}

const handlers = {
  'GET /tickets': async (event, deps) => {
    const query = event.queryStringParameters ?? {};
    const limit = parseLimit(query); // checked before nextToken
    return json(200, await service.list(deps, { limit, nextToken: query.nextToken }));
  },
  'POST /tickets': async (event, deps) => json(201, await service.create(deps, parseBody(event))),
  'GET /tickets/{id}': async (event, deps) => json(200, await service.get(deps, parseId(event))),
  'PUT /tickets/{id}': async (event, deps) => {
    const id = parseId(event);
    return json(200, await service.update(deps, id, parseBody(event)));
  },
  'DELETE /tickets/{id}': async (event, deps) => {
    await service.remove(deps, parseId(event));
    return noContent();
  },
};

export async function route(event, deps) {
  try {
    const routeKey = event?.routeKey;
    const handler = typeof routeKey === 'string' && Object.hasOwn(handlers, routeKey) ? handlers[routeKey] : null;
    if (handler === null) throw new HttpError(404, 'Not found');
    return await handler(event, deps);
  } catch (err) {
    return errorResponse(err);
  }
}
