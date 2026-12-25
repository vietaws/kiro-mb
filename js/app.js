// App wiring: state, events and the token stack. UI code is in ui.js, data access in api.js.
//
// Pagination model (Req 1.3-1.6):
//   tokenStack holds the cursor of every page visited so far, first page first.
//   The first page's cursor is null, and the last entry is the cursor of the page on screen.
//   Next pushes the last received nextToken, Previous pops, and a reload reuses the top entry.
import { PAGE_SIZE } from './constants.js';
import { listTickets, getTicket, createTicket, updateTicket, deleteTicket } from './api.js';
import {
  renderTicketTable,
  setPaginationState,
  openTicketForm,
  closeTicketForm,
  openViewModal,
  openDeleteConfirm,
  closeModals,
  showToast,
  withPending,
} from './ui.js';

const NAV_BUTTONS = ['create-btn', 'prev-btn', 'next-btn'];

let tokenStack = [null]; // cursors of visited pages; the last one is the page shown
let nextToken = null; // nextToken last received for the page shown
let busy = false; // true while any Mock_API request started by this module is pending

const isNotFound = (err) => err?.status === 404;
const isInvalid = (err) => err?.status === 400;

function showError(err, fallback = 'Something went wrong. Please try again.') {
  showToast(err?.message || fallback);
}

function refreshPagination() {
  setPaginationState({ isFirstPage: tokenStack.length <= 1, nextToken });
}

/**
 * Run an API task with the loading indicator on and the navigation buttons disabled.
 * The pagination buttons are re-evaluated afterwards, because withPending re-enables
 * whatever it disabled once the task settles (Req 6.5).
 */
async function pending(task) {
  busy = true;
  try {
    return await withPending(NAV_BUTTONS, task);
  } finally {
    busy = false;
    refreshPagination();
  }
}

/**
 * Fetch and show the page at the top of `stack` (default: the current stack).
 * If that page is empty and is not the first, step back one page at a time (the last
 * ticket on it was deleted), so the user never lands on an empty page 2+ (Req 1.7 only
 * applies when the list itself is empty).
 * The stack is replaced only after the request succeeds, so a failed Next/Previous
 * leaves the current page and its cursor untouched.
 * @returns {Promise<boolean>} true when the page was shown
 */
async function loadPage(stack = tokenStack) {
  const working = [...stack];
  try {
    const page = await pending(async () => {
      for (;;) {
        const result = await listTickets({ limit: PAGE_SIZE, nextToken: working[working.length - 1] });
        if (result.items.length === 0 && working.length > 1) {
          working.pop();
          continue;
        }
        return result;
      }
    });
    tokenStack = working;
    nextToken = page.nextToken ?? null;
    renderTicketTable(page.items, { onSelect: handleSelect });
    refreshPagination();
    return true;
  } catch (err) {
    showError(err, 'Could not load tickets.');
    return false;
  }
}

/** Reload the page on screen using its original cursor (Req 3.5, 5.3). */
const reloadCurrent = () => loadPage(tokenStack);

/** Back to the first page with a fresh stack (Req 2.6). */
const reloadFirst = () => loadPage([null]);

// ---------------------------------------------------------------------------
// Pagination (Req 1.3, 1.4)
// ---------------------------------------------------------------------------

function handleNext() {
  if (busy || nextToken === null) return;
  loadPage([...tokenStack, nextToken]);
}

function handlePrevious() {
  if (busy || tokenStack.length <= 1) return;
  loadPage(tokenStack.slice(0, -1));
}

// ---------------------------------------------------------------------------
// Create (Req 2.6)
// ---------------------------------------------------------------------------

async function submitCreate(payload) {
  try {
    await pending(() => createTicket(payload));
  } catch (err) {
    if (isInvalid(err)) throw err; // the form shows the field errors and stays open
    showError(err, 'Could not create the ticket.');
    return; // keep the form open so the input is not lost
  }
  closeTicketForm();
  await reloadFirst();
}

function handleCreate() {
  if (busy) return;
  openTicketForm({ mode: 'create', onSubmit: submitCreate });
}

// ---------------------------------------------------------------------------
// View -> Edit / Delete (Req 3.1, 3.5, 5.1, 5.3)
// ---------------------------------------------------------------------------

/** Row selected: fetch the latest record, then show it. 404 means it was deleted elsewhere. */
async function handleSelect(id) {
  if (busy) return;
  let ticket;
  try {
    ticket = await pending(() => getTicket(id));
  } catch (err) {
    if (isNotFound(err)) {
      showToast('Ticket not found');
      await reloadCurrent(); // runs while the toast is visible; nothing waits for it
    } else {
      showError(err, 'Could not load the ticket.');
    }
    return;
  }
  openViewModal(ticket, { onEdit: handleEdit, onDelete: handleDelete });
}

function handleEdit(ticket) {
  openTicketForm({
    mode: 'edit',
    ticket,
    onSubmit: (payload) => submitEdit(ticket, payload),
  });
}

async function submitEdit(ticket, payload) {
  try {
    // The form omits the immutable creator; the API validates it, so send it back unchanged.
    await pending(() => updateTicket(ticket.id, { ...payload, creator: ticket.creator }));
  } catch (err) {
    if (isInvalid(err)) throw err; // inline errors, modal stays open
    if (isNotFound(err)) {
      closeTicketForm();
      showToast('Ticket not found');
      await reloadCurrent();
      return;
    }
    showError(err, 'Could not save the ticket.');
    return;
  }
  closeTicketForm();
  await reloadCurrent(); // same cursor, so the edited ticket stays where it was
}

function handleDelete(ticket) {
  const confirm = openDeleteConfirm(ticket, {
    onConfirm: async () => {
      if (busy) return;
      confirm.setBusy(true);
      try {
        await pending(() => deleteTicket(ticket.id));
      } catch (err) {
        if (isNotFound(err)) {
          confirm.close();
          showToast('Ticket not found');
          await reloadCurrent();
        } else {
          confirm.setBusy(false); // leave the prompt open so the user can retry or cancel
          showError(err, 'Could not delete the ticket.');
        }
        return;
      }
      confirm.close();
      closeModals();
      await reloadCurrent(); // falls back a page if this one is now empty
    },
  });
}

// ---------------------------------------------------------------------------
// Startup (Req 1.1)
// ---------------------------------------------------------------------------

document.getElementById('create-btn').addEventListener('click', handleCreate);
document.getElementById('next-btn').addEventListener('click', handleNext);
document.getElementById('prev-btn').addEventListener('click', handlePrevious);

refreshPagination();
reloadFirst();
