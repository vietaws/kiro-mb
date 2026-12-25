// Api_Client: fetch-based client for the Ticket_API (Req 12).
// Exports mirror the former mock client so app.js and ui.js are unchanged.
import { API_BASE_URL } from './config.js';

const UNREACHABLE_MESSAGE = 'Cannot reach the ticket service. Check your connection and try again.';

/** Rejection type: carries the HTTP `status` (0 = network failure), plus `errors[]` when provided. */
export class ApiError extends Error {
  constructor(status, message, errors) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    if (errors !== undefined) this.errors = errors;
  }
}

/** Parses a JSON body, tolerating empty or non-JSON bodies (returns undefined). */
async function readJson(response) {
  try {
    const text = await response.text();
    return text ? JSON.parse(text) : undefined;
  } catch {
    return undefined;
  }
}

async function request(method, path, body) {
  const init = { method };
  if (body !== undefined) {
    init.headers = { 'content-type': 'application/json' };
    init.body = JSON.stringify(body);
  }

  let response;
  try {
    response = await fetch(`${API_BASE_URL}${path}`, init);
  } catch {
    throw new ApiError(0, UNREACHABLE_MESSAGE);
  }

  if (response.status === 204) return undefined;

  const data = await readJson(response);
  if (!response.ok) {
    const payload = data !== null && typeof data === 'object' ? data : {};
    throw new ApiError(
      response.status,
      typeof payload.message === 'string' ? payload.message : response.statusText,
      payload.errors,
    );
  }
  return data;
}

const ticketPath = (id) => `/tickets/${encodeURIComponent(id)}`;

export function listTickets({ limit, nextToken } = {}) {
  const params = new URLSearchParams();
  if (limit !== undefined && limit !== null) params.set('limit', String(limit));
  if (nextToken !== undefined && nextToken !== null) params.set('nextToken', nextToken);
  const query = params.toString();
  return request('GET', query ? `/tickets?${query}` : '/tickets');
}

export function getTicket(id) {
  return request('GET', ticketPath(id));
}

export function createTicket(input) {
  return request('POST', '/tickets', input);
}

export function updateTicket(id, input) {
  return request('PUT', ticketPath(id), input);
}

export function deleteTicket(id) {
  return request('DELETE', ticketPath(id));
}
