// Pure ticket validation (no DOM, no I/O). Shared by the UI and the Api_Client
// so both apply identical rules (Req 2.2-2.4, 3.2, 4.2).
//
// Status transitions are intentionally unrestricted (Req 4.1): only the new
// ticket state is inspected, and any `previousStatus` field is ignored.

export const TITLE_MAX_LENGTH = 100;
export const DESCRIPTION_MAX_LENGTH = 2000;

const RESOLVED = 'Resolved';

function isBlankSelection(value) {
  return value === undefined || value === null || value === '';
}

/**
 * Validate a ticket input.
 * @param {object} t Ticket input (new state).
 * @returns {Object<string,string>} Map of field name to error message.
 *   Empty object when the ticket is valid.
 */
export function validateTicket(t) {
  const ticket = t ?? {};
  const errors = {};

  const { title, description, category, creator, status, resolver } = ticket;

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
  }

  if (isBlankSelection(creator)) {
    errors.creator = 'Creator is required.';
  }

  if (status === RESOLVED && isBlankSelection(resolver)) {
    errors.resolver = 'Resolver is required when status is Resolved.';
  }

  return errors;
}
