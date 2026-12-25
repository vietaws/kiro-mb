// Server-side ticket validation. Copy of js/validation.js (same rules and
// messages) plus enum checks for category, status, sla, creator and resolver.
// The copy is kept in sync by the parity property test.
import { CATEGORIES, STATUSES, SLA_HOURS, USERS } from './constants.mjs';

export const TITLE_MAX_LENGTH = 100;
export const DESCRIPTION_MAX_LENGTH = 2000;

const RESOLVED = 'Resolved';
const SLA_VALUES = Object.keys(SLA_HOURS);
const USER_IDS = USERS.map((u) => u.id);

function isBlankSelection(value) {
  return value === undefined || value === null || value === '';
}

/**
 * Validate a ticket (new state, after create defaults or update merge).
 * @param {object} t Ticket input.
 * @returns {Object<string,string>} Map of field name to error message.
 *   Empty object when the ticket is valid.
 */
export function validateTicket(t) {
  const ticket = t ?? {};
  const errors = {};

  const { title, description, category, creator, status, sla, resolver } = ticket;

  if (typeof title !== 'string' || title.length === 0) {
    errors.title = 'Title is required.';
  } else if (title.length > TITLE_MAX_LENGTH) {
    errors.title = `Title must be at most ${TITLE_MAX_LENGTH} characters.`;
  }

  if (typeof description !== 'string' || description.length === 0) {
    errors.description = 'Description is required.';
  } else if (description.length > DESCRIPTION_MAX_LENGTH) {
    errors.description = `Description must be at most ${DESCRIPTION_MAX_LENGTH} characters.`;
  }

  if (isBlankSelection(category)) {
    errors.category = 'Category is required.';
  } else if (!CATEGORIES.includes(category)) {
    errors.category = 'Category is not a valid value.';
  }

  if (isBlankSelection(creator)) {
    errors.creator = 'Creator is required.';
  } else if (!USER_IDS.includes(creator)) {
    errors.creator = 'Creator is not a valid value.';
  }

  // status and sla have no "is required" rule: null, '' and undefined are
  // rejected as invalid values.
  if (!STATUSES.includes(status)) {
    errors.status = 'Status is not a valid value.';
  }

  if (!SLA_VALUES.includes(sla)) {
    errors.sla = 'SLA is not a valid value.';
  }

  if (!isBlankSelection(resolver)) {
    if (!USER_IDS.includes(resolver)) {
      errors.resolver = 'Resolver is not a valid value.';
    }
  } else if (status === RESOLVED) {
    errors.resolver = 'Resolver is required when status is Resolved.';
  }

  return errors;
}
