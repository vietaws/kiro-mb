# Design Document
## Overview
Vanilla ES-module SPA. UI code talks only to `api.js`, whose signatures mirror the future REST API (Req 6), so a real `fetch` client can replace the mock without UI changes. Key decisions: stable keyset pagination with no totals (future DynamoDB `Query` on a time-ordered GSI, never `Scan`); hard delete; SLA shown as label + hours only.

## Architecture
```mermaid
flowchart LR
  UI[ui.js: table, modals, toast] --> APP[app.js: state, events, token stack]
  APP --> VAL[validation.js] & API[api.js: Mock_API] --> MEM[(in-memory seed)]
  CONST[constants.js] --> UI & VAL & API
```

## Components and Interfaces
- `constants.js`: `CATEGORIES`, `STATUSES`, `SLA_HOURS {Critical:4, High:8, Medium:24, Low:72}`, `USERS [{id,name}]`, `PAGE_SIZE = 20` (Req 1.1, 2.1).
- `validation.js`: `validateTicket(t) -> {field: message}`, empty object when valid; it does not restrict status transitions (Req 2.2-2.4, 3.2, 4.1, 4.2).
- `api.js` (async, 200-400 ms fake latency) (Req 6):
  - `listTickets({limit, nextToken}) -> {items, nextToken|null}`, ordered by `createdDate` desc then `id` desc (Req 1.1).
  - `getTicket(id)`, `createTicket(input)`, `updateTicket(id, input)`, `deleteTicket(id)`.
  - Assigns Ticket_Id and Timestamps; sets/clears `resolvedDate`; allows any Status transition; ignores immutable fields on edit (Req 2.5, 3.3, 3.4, 4.1, 4.3, 4.4, 5.2).
- `app.js`: holds `tokenStack` (tokens of pages already visited) for Previous (Req 1.3-1.6); closes the create modal and reloads the first page after create; reloads the current page using its original cursor after edit or delete (Req 2.6, 3.5, 5.3); disables triggering buttons while pending (Req 6.5).
- `ui.js`: renders rows (Req 1.2), empty state (1.7), modals with inline errors, delete confirmation (5.1), SLA hours in view (3.1), toast (3.5). Converts Timestamps to local time in one helper.

## Data Models
```js
{ id: "TCK-0001", title, description, category, sla: "Low", status: "Open", creator: "u1",
  resolver: "u2" | null, createdDate, lastUpdatedDate, resolvedDate: null } // ISO 8601 UTC
```
Next_Token in the mock is base64 of the `{createdDate, id}` sort key of the last ticket on the previous page; `null` requests the first page. A request with a token returns tickets strictly after that cursor in `createdDate` desc, `id` desc order. The UI treats the token as opaque. Because both cursor fields are immutable, inserting or deleting tickets does not shift existing cursor positions.

## Error Handling
| Case | Mock_API | Ticket_App |
|---|---|---|
| Invalid input | reject `{status:400, message, errors[]}` | inline field errors, modal stays open |
| Unknown id | reject `{status:404}` | toast + reload current page (Req 3.5) |
| Immutable fields on edit | ignores `id`, `creator`, `createdDate` (Req 3.4) | fields read-only |

## Testing Strategy
Property-based tests are omitted: the agreed setup has no dependencies, and the logic is small enough for example tests. `node --test tests/` covers:
- `validation.js`: boundaries 0/1/100/101 and 2000/2001 chars, missing fields, Resolved without resolver, and no status-transition restrictions.
- `api.js`: id sequence, `createdDate`/`lastUpdatedDate` timestamps, `resolvedDate` set/clear, hard delete, 20-item pages, deterministic `createdDate`/`id` ordering, final `nextToken` null, stable keyset pagination when a page is reloaded after deletion, and 400/404 responses.
- UI rendering and cursor reuse during current-page reloads: manual smoke checklist.

## Future Considerations
These items are outside the current frontend-only scope:
- Replace `Mock_API` with API Gateway, Lambda and DynamoDB behind the existing `api.js` interface when persistence and shared tickets are required.
- Add authentication, role-based authorization and audit history before handling real banking customer data; enforce validation and immutable fields server-side.
- Add search, filtering, sorting and configurable page sizes when agents need to locate tickets without paging through the full list.
- Add due-date calculation, breach indicators and notifications only if SLA becomes operational rather than informational.
- Add automated browser tests and an accessibility checklist before production, covering keyboard navigation, focus management, modals and loading states.
