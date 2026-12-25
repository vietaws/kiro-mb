// UI helpers: table rendering, empty state, pagination controls.
// All user-supplied values are written with textContent / createTextNode, never innerHTML.
// DOM lookups happen lazily inside functions so the module can be imported outside a browser.

import { USERS } from './constants.js';

const PLACEHOLDER = '\u2014'; // em dash for missing values

const $ = (id) => document.getElementById(id);

// ---------------------------------------------------------------------------
// Shared helpers
// ---------------------------------------------------------------------------

/**
 * Convert an ISO 8601 UTC Timestamp to a string in the browser's local time.
 * Returns an em dash for missing or unparsable values.
 * This is the only place Timestamps are formatted (reuse it in later modals).
 */
export function formatTimestamp(iso) {
  if (!iso) return PLACEHOLDER;
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return PLACEHOLDER;
  return date.toLocaleString();
}

/** Resolve a user id to a display name; em dash when unassigned, raw id if unknown. */
export function userName(userId) {
  if (!userId) return PLACEHOLDER;
  const user = USERS.find((u) => u.id === userId);
  return user ? user.name : String(userId);
}

// ---------------------------------------------------------------------------
// Ticket table (Req 1.2, 1.7)
// ---------------------------------------------------------------------------

function appendCell(row, text) {
  const td = document.createElement('td');
  td.textContent = text;
  row.appendChild(td);
}

function buildRow(ticket, onSelect) {
  const row = document.createElement('tr');
  row.dataset.ticketId = ticket.id;
  row.tabIndex = 0;

  appendCell(row, ticket.id);
  appendCell(row, ticket.title);
  appendCell(row, ticket.category);
  appendCell(row, ticket.sla);
  appendCell(row, ticket.status);
  appendCell(row, userName(ticket.resolver));
  appendCell(row, formatTimestamp(ticket.lastUpdatedDate));

  if (typeof onSelect === 'function') {
    const select = () => onSelect(ticket.id, ticket);
    row.addEventListener('click', select);
    row.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        select();
      }
    });
  }
  return row;
}

/**
 * Show or hide the empty-state message. When shown, the table is hidden.
 */
export function setEmptyState(isEmpty) {
  $('empty-state').hidden = !isEmpty;
  $('ticket-table').hidden = isEmpty;
}

/**
 * Replace the table body with one row per ticket and toggle the empty state.
 * @param {Array<object>} items tickets for the current page
 * @param {{onSelect?: (id: string, ticket: object) => void}} [options]
 *        onSelect is called when a row is clicked, or activated with Enter/Space.
 */
export function renderTicketTable(items, { onSelect } = {}) {
  const tickets = Array.isArray(items) ? items : [];
  const body = $('ticket-body');
  body.replaceChildren(...tickets.map((ticket) => buildRow(ticket, onSelect)));
  setEmptyState(tickets.length === 0);
}

// ---------------------------------------------------------------------------
// Pagination controls (Req 1.5, 1.6)
// ---------------------------------------------------------------------------

/**
 * Set Previous/Next disabled state.
 * Previous is disabled on the first page; Next is disabled when nextToken is null.
 * @param {{isFirstPage: boolean, nextToken: string|null}} state
 */
export function setPaginationState({ isFirstPage, nextToken }) {
  $('prev-btn').disabled = Boolean(isFirstPage);
  $('next-btn').disabled = nextToken === null || nextToken === undefined;
}

// ---------------------------------------------------------------------------
// Modals, toast, loading indicator: added by tasks 5.2 and 5.3 below this line.
// ---------------------------------------------------------------------------

// ---- Ticket form (task 5.2) ----
// Create/edit modal. Values are written with textContent / .value only (never innerHTML).
// Section-private names are prefixed with "tf"/"TF" so they cannot collide with other sections.

import {
  CATEGORIES as TF_CATEGORIES,
  STATUSES as TF_STATUSES,
  SLA_HOURS as TF_SLA_HOURS,
  USERS as TF_USERS,
} from './constants.js';
import { validateTicket as tfValidateTicket } from './validation.js';

const TF_BACKDROP_ID = 'ticket-form-backdrop';
const TF_DEFAULTS = { sla: 'Low', status: 'Open' }; // Req 2.1

// State of the single open form (null when closed).
let tfState = null;

function tfEl(tag, props = {}, children = []) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (key === 'className') node.className = value;
    else if (key === 'text') node.textContent = value;
    else node[key] = value;
  }
  for (const child of children) node.appendChild(child);
  return node;
}

function tfOption(value, label) {
  return tfEl('option', { value, text: label });
}

/** Wrap a control in a labelled field with an empty inline-error slot. */
function tfField(name, labelText, control) {
  const errorId = `tf-error-${name}`;
  control.id = `tf-${name}`;
  control.name = name;
  const label = tfEl('label', { text: labelText, htmlFor: control.id });
  const error = tfEl('div', { className: 'field-error', id: errorId, hidden: true });
  error.setAttribute('role', 'alert');
  return tfEl('div', { className: 'form-field', id: `tf-field-${name}` }, [label, control, error]);
}

function tfSelect(options, { blankLabel } = {}) {
  const select = tfEl('select');
  if (blankLabel !== undefined) select.appendChild(tfOption('', blankLabel));
  for (const [value, label] of options) select.appendChild(tfOption(value, label));
  return select;
}

function tfReadOnly(name, labelText, value) {
  const input = tfEl('input', { type: 'text', value, readOnly: true, className: 'tf-readonly' });
  input.setAttribute('aria-readonly', 'true');
  return tfField(name, labelText, input);
}

function tfReadValues(form) {
  const get = (name) => form.elements[name].value;
  return {
    title: get('title'),
    description: get('description'),
    category: get('category'),
    sla: get('sla'),
    status: get('status'),
    resolver: get('resolver') || null, // blank option -> null
  };
}

function tfSetFormError(message) {
  if (!tfState) return;
  tfState.formError.textContent = message || '';
  tfState.formError.hidden = !message;
}

/** Remove all inline errors from the open form. */
export function clearTicketFormErrors() {
  const backdrop = document.getElementById(TF_BACKDROP_ID);
  if (!backdrop) return;
  for (const node of backdrop.querySelectorAll('.field-error')) {
    node.textContent = '';
    node.hidden = true;
  }
  for (const control of backdrop.querySelectorAll('[aria-invalid]')) {
    control.removeAttribute('aria-invalid');
    control.removeAttribute('aria-describedby');
  }
  tfSetFormError('');
}

/**
 * Show inline errors on the open form.
 * @param {Object<string,string>|Array<{field:string,message:string}>|{errors:Array}} errors
 *   a validateTicket result ({field: message}), an API 400 errors[] array, or the
 *   rejected API error object ({status, message, errors[]}).
 * Errors for unknown fields (or without a field) go to the form-level message.
 * Focuses the first field that has an error. Returns the number of errors shown.
 */
export function showTicketFormErrors(errors) {
  const backdrop = document.getElementById(TF_BACKDROP_ID);
  if (!backdrop || !tfState) return 0;

  let list = [];
  if (Array.isArray(errors)) {
    list = errors;
  } else if (errors && Array.isArray(errors.errors)) {
    list = errors.errors;
  } else if (errors && typeof errors === 'object') {
    list = Object.entries(errors).map(([field, message]) => ({ field, message }));
  }

  clearTicketFormErrors();
  let firstInvalid = null;
  let count = 0;
  for (const item of list) {
    const message = String(item?.message ?? '');
    const slot = item?.field ? backdrop.querySelector(`#tf-error-${CSS.escape(String(item.field))}`) : null;
    const control = item?.field ? tfState.form.elements[item.field] : null;
    if (slot && control) {
      slot.textContent = message;
      slot.hidden = false;
      control.setAttribute('aria-invalid', 'true');
      control.setAttribute('aria-describedby', slot.id);
      firstInvalid = firstInvalid ?? control;
    } else {
      tfSetFormError(message);
    }
    count += 1;
  }
  if (firstInvalid) firstInvalid.focus();
  return count;
}

function tfFocusables(backdrop) {
  return [...backdrop.querySelectorAll('button, input, select, textarea')].filter(
    (node) => !node.disabled && !node.hidden && node.type !== 'hidden',
  );
}

function tfOnKeydown(event) {
  const backdrop = document.getElementById(TF_BACKDROP_ID);
  if (!backdrop || !tfState) return;
  const root = document.getElementById('modal-root');
  // Only react while this form is the topmost modal.
  if (root && root.lastElementChild !== backdrop) return;

  if (event.key === 'Escape') {
    event.preventDefault();
    tfCancel();
  } else if (event.key === 'Tab') {
    const items = tfFocusables(backdrop);
    if (items.length === 0) return;
    const first = items[0];
    const last = items[items.length - 1];
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  }
}

function tfCancel() {
  const onCancel = tfState?.onCancel;
  closeTicketForm();
  if (typeof onCancel === 'function') onCancel();
}

async function tfHandleSubmit(event) {
  event.preventDefault();
  if (!tfState || tfState.pending) return;
  const { form, mode, ticket, onSubmit, submitBtn } = tfState;

  const values = tfReadValues(form);
  // creator is chosen in create mode and immutable in edit mode (Req 3.4).
  const creator = mode === 'create' ? form.elements.creator.value : ticket?.creator;
  const payload = mode === 'create' ? { ...values, creator } : values;

  const errors = tfValidateTicket({ ...values, creator });
  if (Object.keys(errors).length > 0) {
    showTicketFormErrors(errors); // block saving; modal stays open
    return;
  }
  clearTicketFormErrors();
  if (typeof onSubmit !== 'function') return;

  const state = tfState;
  state.pending = true;
  submitBtn.disabled = true;
  try {
    await onSubmit(payload, ticket ?? null);
  } catch (err) {
    // API 400 {message, errors[]}: show inline and keep the modal open.
    if (tfState === state) {
      const shown = showTicketFormErrors(err);
      if (shown === 0) tfSetFormError(err?.message || 'Could not save the ticket.');
    }
  } finally {
    state.pending = false;
    submitBtn.disabled = false;
  }
}

/** Close the ticket form (no-op when closed) and restore focus to the opener. */
export function closeTicketForm() {
  const backdrop = document.getElementById(TF_BACKDROP_ID);
  document.removeEventListener('keydown', tfOnKeydown);
  const opener = tfState?.opener;
  tfState = null;
  if (backdrop) backdrop.remove();
  if (opener && typeof opener.focus === 'function' && document.contains(opener)) opener.focus();
}

/**
 * Open the create/edit modal in #modal-root.
 * @param {{mode?: 'create'|'edit', ticket?: object,
 *          onSubmit?: (payload: object, ticket: object|null) => (void|Promise),
 *          onCancel?: () => void}} options
 *   onSubmit receives only validated, editable fields (plus `creator` in create mode).
 *   The form does not close itself on success: the caller calls closeTicketForm().
 *   If onSubmit rejects with an API 400 ({errors:[{field,message}]}), errors show inline.
 */
export function openTicketForm({ mode = 'create', ticket = null, onSubmit, onCancel } = {}) {
  closeTicketForm();
  const isEdit = mode === 'edit';
  const source = isEdit ? ticket ?? {} : { ...TF_DEFAULTS };

  const title = tfEl('input', { type: 'text', value: source.title ?? '' });
  title.autocomplete = 'off';
  const description = tfEl('textarea', { rows: 5, value: source.description ?? '' });
  const category = tfSelect(TF_CATEGORIES.map((c) => [c, c]), { blankLabel: 'Select a category' });
  category.value = source.category ?? '';
  const sla = tfSelect(Object.keys(TF_SLA_HOURS).map((k) => [k, `${k} (${TF_SLA_HOURS[k]}h)`]));
  sla.value = source.sla ?? TF_DEFAULTS.sla;
  const status = tfSelect(TF_STATUSES.map((s) => [s, s])); // any Status selectable (Req 4.1)
  status.value = source.status ?? TF_DEFAULTS.status;
  const resolver = tfSelect(TF_USERS.map((u) => [u.id, u.name]), { blankLabel: 'Unassigned' });
  resolver.value = source.resolver ?? '';

  const fields = [];
  if (isEdit) fields.push(tfReadOnly('id', 'ID', source.id ?? ''));
  fields.push(
    tfField('title', 'Title', title),
    tfField('description', 'Description', description),
    tfField('category', 'Category', category),
    tfField('sla', 'SLA', sla),
    tfField('status', 'Status', status),
  );
  if (isEdit) {
    fields.push(tfReadOnly('creator', 'Creator', userName(source.creator)));
  } else {
    const creator = tfSelect(TF_USERS.map((u) => [u.id, u.name]), { blankLabel: 'Select a creator' });
    creator.value = source.creator ?? '';
    fields.push(tfField('creator', 'Creator', creator));
  }
  fields.push(tfField('resolver', 'Resolver', resolver));
  if (isEdit) {
    fields.push(
      tfReadOnly('createdDate', 'Created', formatTimestamp(source.createdDate)),
      tfReadOnly('lastUpdatedDate', 'Last updated', formatTimestamp(source.lastUpdatedDate)),
      tfReadOnly('resolvedDate', 'Resolved', formatTimestamp(source.resolvedDate)),
    );
  }

  const heading = tfEl('h2', { id: 'tf-heading', text: isEdit ? 'Edit ticket' : 'New ticket' });
  const formError = tfEl('div', { className: 'field-error tf-form-error', hidden: true });
  formError.setAttribute('role', 'alert');
  const cancelBtn = tfEl('button', { type: 'button', className: 'btn', text: 'Cancel' });
  const submitBtn = tfEl('button', {
    type: 'submit',
    className: 'btn btn-primary',
    text: isEdit ? 'Save changes' : 'Create ticket',
  });
  const actions = tfEl('div', { className: 'modal-actions' }, [cancelBtn, submitBtn]);
  const form = tfEl('form', { noValidate: true }, [...fields, formError, actions]);

  const modal = tfEl('div', { className: 'modal' }, [heading, form]);
  modal.setAttribute('role', 'dialog');
  modal.setAttribute('aria-modal', 'true');
  modal.setAttribute('aria-labelledby', 'tf-heading');
  const backdrop = tfEl('div', { className: 'modal-backdrop', id: TF_BACKDROP_ID }, [modal]);

  tfState = {
    mode: isEdit ? 'edit' : 'create',
    ticket: isEdit ? ticket : null,
    onSubmit,
    onCancel,
    form,
    formError,
    submitBtn,
    pending: false,
    opener: document.activeElement,
  };

  form.addEventListener('submit', tfHandleSubmit);
  cancelBtn.addEventListener('click', tfCancel);
  document.addEventListener('keydown', tfOnKeydown);
  $('modal-root').appendChild(backdrop);
  title.focus(); // first field
  return backdrop;
}
// ---- End ticket form (task 5.2) ----

// ---- View, delete confirm, toast, loading (task 5.3) ----
// Self-contained: own import alias and own helpers so it does not collide with the form section (task 5.2).

import { SLA_HOURS as VIEW_SLA_HOURS } from './constants.js';

const FOCUSABLE_SELECTOR = [
  'button:not([disabled])',
  '[href]',
  'input:not([disabled])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(',');

const TOAST_DURATION_MS = 4000;

// Dialogs opened by this section (view and delete-confirm only).
const openTaskDialogs = new Set();
let dialogSeq = 0;

function makeButton(label, className) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = className;
  button.textContent = label;
  return button;
}

/**
 * Mount an accessible dialog in #modal-root.
 * Focus moves into the dialog, Tab is kept inside it, Escape calls onEscape,
 * and focus returns to the previously focused element on close.
 * @returns {{close: () => void, backdrop: HTMLElement, modal: HTMLElement}}
 */
function mountDialog({ title, content, actions, initialFocus, onEscape, onBackdropClick }) {
  const previouslyFocused = document.activeElement;
  const titleId = `dialog-title-${++dialogSeq}`;

  const backdrop = document.createElement('div');
  backdrop.className = 'modal-backdrop';

  const modal = document.createElement('div');
  modal.className = 'modal';
  modal.setAttribute('role', 'dialog');
  modal.setAttribute('aria-modal', 'true');
  modal.setAttribute('aria-labelledby', titleId);
  modal.tabIndex = -1;

  const heading = document.createElement('h2');
  heading.id = titleId;
  heading.textContent = title;

  const actionBar = document.createElement('div');
  actionBar.className = 'modal-actions';
  actionBar.append(...actions);

  modal.append(heading, content, actionBar);
  backdrop.appendChild(modal);

  backdrop.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      if (onEscape) onEscape();
      return;
    }
    if (event.key !== 'Tab') return;
    const focusable = Array.from(modal.querySelectorAll(FOCUSABLE_SELECTOR));
    if (focusable.length === 0) {
      event.preventDefault();
      modal.focus();
      return;
    }
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    if (event.shiftKey && (document.activeElement === first || document.activeElement === modal)) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  });

  if (onBackdropClick) {
    backdrop.addEventListener('click', (event) => {
      if (event.target === backdrop) onBackdropClick();
    });
  }

  const dialog = {
    backdrop,
    modal,
    close() {
      if (!openTaskDialogs.has(dialog)) return;
      openTaskDialogs.delete(dialog);
      backdrop.remove();
      if (previouslyFocused && previouslyFocused.isConnected && typeof previouslyFocused.focus === 'function') {
        previouslyFocused.focus();
      }
    },
  };

  openTaskDialogs.add(dialog);
  $('modal-root').appendChild(backdrop);
  (initialFocus || modal).focus();
  return dialog;
}

/**
 * Close every view / delete-confirm dialog opened by this section.
 * Does not invoke any callbacks. The create/edit form modal is not affected.
 */
export function closeModals() {
  Array.from(openTaskDialogs).forEach((dialog) => dialog.close());
}

// ---------------------------------------------------------------------------
// View modal (Req 3.1)
// ---------------------------------------------------------------------------

function slaHoursText(sla) {
  const hours = VIEW_SLA_HOURS[sla];
  return hours === undefined ? PLACEHOLDER : `${hours} hours`;
}

function buildDetailList(ticket) {
  const rows = [
    ['ID', ticket.id],
    ['Title', ticket.title],
    ['Description', ticket.description],
    ['Category', ticket.category],
    ['SLA', ticket.sla],
    ['SLA hours', slaHoursText(ticket.sla)],
    ['Status', ticket.status],
    ['Creator', userName(ticket.creator)],
    ['Resolver', userName(ticket.resolver)],
    ['Created', formatTimestamp(ticket.createdDate)],
    ['Last updated', formatTimestamp(ticket.lastUpdatedDate)],
    ['Resolved', formatTimestamp(ticket.resolvedDate)],
  ];
  const list = document.createElement('dl');
  list.className = 'detail-list';
  for (const [label, value] of rows) {
    const dt = document.createElement('dt');
    dt.textContent = label;
    const dd = document.createElement('dd');
    dd.textContent = value === undefined || value === null || value === '' ? PLACEHOLDER : String(value);
    list.append(dt, dd);
  }
  return list;
}

/**
 * Open the read-only view modal showing all Ticket fields plus the SLA hours.
 * Edit and Delete close the view modal, then call onEdit(ticket) / onDelete(ticket).
 * Close button, Escape and backdrop click close it and call onClose().
 * @param {object} ticket
 * @param {{onEdit?: (ticket: object) => void, onDelete?: (ticket: object) => void, onClose?: () => void}} [handlers]
 * @returns {{close: () => void}}
 */
export function openViewModal(ticket, { onEdit, onDelete, onClose } = {}) {
  const editBtn = makeButton('Edit', 'btn btn-primary');
  const deleteBtn = makeButton('Delete', 'btn btn-danger');
  const closeBtn = makeButton('Close', 'btn');

  const dismiss = () => {
    dialog.close();
    if (typeof onClose === 'function') onClose();
  };
  const act = (handler) => () => {
    dialog.close();
    if (typeof handler === 'function') handler(ticket);
  };

  editBtn.addEventListener('click', act(onEdit));
  deleteBtn.addEventListener('click', act(onDelete));
  closeBtn.addEventListener('click', dismiss);

  const dialog = mountDialog({
    title: `Ticket ${ticket.id}`,
    content: buildDetailList(ticket),
    actions: [deleteBtn, editBtn, closeBtn],
    initialFocus: closeBtn,
    onEscape: dismiss,
    onBackdropClick: dismiss,
  });
  return { close: dialog.close };
}

// ---------------------------------------------------------------------------
// Delete confirmation (Req 5.1)
// ---------------------------------------------------------------------------

/**
 * Ask for confirmation before deleting. Nothing is deleted here; the caller does that in onConfirm.
 * Confirm does NOT close the dialog, so the caller can keep it open while the request is pending
 * (use the returned setBusy) and call close() when finished. Cancel button and Escape close the
 * dialog and call onCancel(). Backdrop clicks are ignored for this destructive prompt.
 * @param {object} ticket
 * @param {{onConfirm?: (ticket: object) => void, onCancel?: () => void}} [handlers]
 * @returns {{close: () => void, setBusy: (isBusy: boolean) => void}}
 */
export function openDeleteConfirm(ticket, { onConfirm, onCancel } = {}) {
  const message = document.createElement('p');
  message.textContent =
    `Delete ticket ${ticket.id} \u201C${ticket.title}\u201D? It will be permanently removed and cannot be recovered.`;

  const confirmBtn = makeButton('Delete', 'btn btn-danger');
  const cancelBtn = makeButton('Cancel', 'btn');
  let busy = false;

  const cancel = () => {
    if (busy) return;
    dialog.close();
    if (typeof onCancel === 'function') onCancel();
  };
  confirmBtn.addEventListener('click', () => {
    if (busy) return;
    if (typeof onConfirm === 'function') onConfirm(ticket);
  });
  cancelBtn.addEventListener('click', cancel);

  const dialog = mountDialog({
    title: 'Delete ticket?',
    content: message,
    actions: [cancelBtn, confirmBtn],
    initialFocus: cancelBtn, // safe default for a destructive prompt
    onEscape: cancel,
  });

  return {
    close: dialog.close,
    setBusy(isBusy) {
      busy = Boolean(isBusy);
      confirmBtn.disabled = busy;
      cancelBtn.disabled = busy;
    },
  };
}

// ---------------------------------------------------------------------------
// Toast (Req 3.5): non-blocking, auto-dismissing, never takes focus or needs acknowledgement
// ---------------------------------------------------------------------------

/**
 * Show a transient message in #toast-root.
 * @param {string} message plain text (written with textContent)
 * @param {{duration?: number}} [options] auto-dismiss delay in ms (default 4000)
 * @returns {() => void} function that dismisses the toast early
 */
export function showToast(message, { duration = TOAST_DURATION_MS } = {}) {
  const toast = document.createElement('div');
  toast.className = 'toast';
  toast.textContent = message;
  $('toast-root').appendChild(toast);

  const dismiss = () => {
    clearTimeout(timer);
    toast.remove();
  };
  const timer = setTimeout(dismiss, duration);
  return dismiss;
}

// ---------------------------------------------------------------------------
// Loading indicator and pending buttons (Req 6.5)
// ---------------------------------------------------------------------------

/** Show or hide the loading indicator while a Mock_API request is pending. */
export function setLoading(isLoading) {
  $('loading').hidden = !isLoading;
  const table = document.getElementById('ticket-table');
  if (table) table.setAttribute('aria-busy', String(Boolean(isLoading)));
}

function resolveButtons(buttons) {
  return Array.from(buttons || [])
    .map((item) => (typeof item === 'string' ? document.getElementById(item) : item))
    .filter(Boolean);
}

/**
 * Disable (true) or re-enable (false) a set of triggering buttons (elements or ids).
 * Only buttons this call disabled are re-enabled, so a button that was already disabled
 * (e.g. Previous on the first page) stays disabled.
 * @returns {() => void} function that restores the buttons (same as calling with false)
 */
export function setButtonsPending(buttons, isPending) {
  const targets = resolveButtons(buttons);
  if (isPending) {
    const changed = targets.filter((button) => !button.disabled);
    changed.forEach((button) => {
      button.disabled = true;
    });
    return () => changed.forEach((button) => {
      button.disabled = false;
    });
  }
  targets.forEach((button) => {
    button.disabled = false;
  });
  return () => {};
}

/**
 * Run an async task with the loading indicator shown and the given buttons disabled.
 * Always restores both, whether the task resolves or rejects, and returns/rethrows its outcome.
 * Note: if the task re-renders pagination (setPaginationState), call it after this returns,
 * because buttons disabled here are re-enabled in the finally step.
 */
export async function withPending(buttons, task) {
  const restore = setButtonsPending(buttons, true);
  setLoading(true);
  try {
    return await task();
  } finally {
    setLoading(false);
    restore();
  }
}
// ---- end View, delete confirm, toast, loading (task 5.3) ----
