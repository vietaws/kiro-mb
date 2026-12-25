// Ticket rules ported from the Mock_API: ids, timestamps, defaults, resolvedDate and the
// editable-field set. Storage goes through the injected repository; `now` and `newId` are
// injected too, so the module is deterministic under test and imports no SDK.
import { HttpError } from './errors.mjs';
import { validateTicket } from './validation.mjs';

const ID_PREFIX = 'TCK-';
const RESOLVED = 'Resolved';
const DEFAULT_SLA = 'Low';
const DEFAULT_STATUS = 'Open';

// Fields a client may change with PUT. Everything else in the body is ignored.
export const EDITABLE_FIELDS = Object.freeze([
  'title',
  'description',
  'category',
  'sla',
  'status',
  'resolver',
]);

const has = (input, key) => key in input;
const blankToNull = (value) => (value === undefined || value === null || value === '' ? null : value);

function assertValid(ticket) {
  const errors = validateTicket(ticket);
  const fields = Object.keys(errors);
  if (fields.length > 0) {
    throw new HttpError(
      400,
      'Validation failed',
      fields.map((field) => ({ field, message: errors[field] })),
    );
  }
}

const notFound = () => new HttpError(404, 'Ticket not found');

export function list({ repo }, { limit, nextToken }) {
  return repo.list({ limit, nextToken });
}

export async function create({ repo, now, newId }, input) {
  const draft = {
    title: input.title,
    description: input.description,
    category: input.category,
    // Defaults apply only when the key is absent; an explicit null or '' reaches validation.
    sla: has(input, 'sla') ? input.sla : DEFAULT_SLA,
    status: has(input, 'status') ? input.status : DEFAULT_STATUS,
    creator: input.creator,
    resolver: blankToNull(input.resolver),
  };
  assertValid(draft);

  const timestamp = now();
  const ticket = {
    id: `${ID_PREFIX}${newId()}`,
    title: draft.title,
    description: draft.description,
    category: draft.category,
    sla: draft.sla,
    status: draft.status,
    creator: draft.creator,
    resolver: draft.resolver,
    createdDate: timestamp,
    lastUpdatedDate: timestamp,
    resolvedDate: draft.status === RESOLVED ? timestamp : null,
  };
  await repo.put(ticket);
  return ticket;
}

export async function get({ repo }, id) {
  const found = await repo.get(id);
  if (found === null) throw notFound();
  return found.ticket;
}

export async function update({ repo, now }, id, input) {
  // Checked before any DynamoDB call.
  if (!EDITABLE_FIELDS.some((field) => has(input, field))) {
    throw new HttpError(400, 'No editable fields provided');
  }

  const found = await repo.get(id);
  if (found === null) throw notFound();
  const { ticket: existing, version } = found;

  // id, creator and createdDate are never taken from the input.
  const merged = { ...existing };
  for (const field of EDITABLE_FIELDS) {
    if (has(input, field)) merged[field] = input[field];
  }
  if (has(input, 'resolver')) merged.resolver = blankToNull(input.resolver);
  assertValid(merged);

  const timestamp = now();
  if (merged.status === RESOLVED) {
    const alreadyResolved = existing.status === RESOLVED && existing.resolvedDate;
    merged.resolvedDate = alreadyResolved ? existing.resolvedDate : timestamp;
  } else if (merged.status === 'Closed') {
    merged.resolvedDate = existing.resolvedDate ?? null;
  } else {
    merged.resolvedDate = null;
  }
  merged.lastUpdatedDate = timestamp;

  await repo.replace(merged, version);
  return merged;
}

export async function remove({ repo }, id) {
  await repo.delete(id);
}
