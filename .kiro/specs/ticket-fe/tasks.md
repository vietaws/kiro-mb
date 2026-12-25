# Implementation Plan
## Overview
Build pure modules test-first (`constants`, `validation`, `api`), then the UI (`ui`, `app`). Each module's tests are written before its implementation.

## Tasks
- [x] 1. Scaffold `index.html`, `css/styles.css`, `package.json` (`"type": "module"`) and `js/constants.js`
  - _Requirements: 1.1, 2.1_
- [x] 2. Validation module
  - [x] 2.1 Write `tests/validation.test.js` first (length boundaries, missing fields, Resolved without resolver, unrestricted status transitions)
    - _Requirements: 2.2, 2.3, 2.4, 4.1, 4.2_
  - [x] 2.2 Implement `validateTicket` in `js/validation.js` without status-transition restrictions
    - _Requirements: 2.2, 2.3, 2.4, 3.2, 4.1, 4.2_
- [x] 3. Mock_API module
  - [x] 3.1 Write `tests/api.test.js` first (ids, created/lastUpdated timestamps, status transitions, resolvedDate set/clear, hard delete, pages, deterministic ordering, stable reload after deletion, null token, 400/404)
    - _Requirements: 1.1, 2.5, 3.3, 3.4, 4.1, 4.3, 4.4, 5.2, 6.3, 6.4_
  - [x] 3.2 Implement CRUD, Ticket_Id sequence, Timestamps, unrestricted Status transitions, `resolvedDate` rules, hard delete, and 400/404 in `js/api.js`
    - _Requirements: 2.5, 3.3, 3.4, 4.1, 4.3, 4.4, 5.2, 6.1, 6.2, 6.3, 6.4_
  - [x] 3.3 Implement stable `createdDate`/`id` keyset cursor pagination with seed data and fake latency; deleting a ticket must not shift existing cursor positions
    - _Requirements: 1.1, 1.3, 1.4, 5.3, 6.1_
- [x] 4. Checkpoint: `node --test tests/` passes
- [x] 5. UI module `js/ui.js`
  - [x] 5.1 Render ticket table, empty state and Next/Previous controls
    - _Requirements: 1.2, 1.5, 1.6, 1.7_
  - [x] 5.2 Build create/edit modal with defaults, all Status choices, read-only fields and inline errors
    - _Requirements: 2.1, 2.2, 2.3, 2.4, 3.2, 3.4, 4.1, 4.2_
  - [x] 5.3 Build view modal, delete confirmation, toast and loading indicator
    - _Requirements: 3.1, 3.5, 5.1, 6.5_
- [x] 6. Wire `js/app.js`: token stack, first-page reload after create, current-page reload with its original cursor after edit/delete, modal close, and disabled buttons while pending
  - _Requirements: 1.3, 1.4, 2.6, 3.5, 5.3, 6.5_
- [ ]* 7. Run the manual browser smoke checklist (one check per acceptance criterion, including delete then reload on page 2)
  - _Requirements: 1.1-6.5_

## Notes
- Open `index.html` through a static server (ES modules do not load from `file://`).
- Future backend, security, discovery, SLA and browser-automation enhancements are documented in `design.md` and are outside this implementation plan.

## Task Dependency Graph
```json
{"waves": [{"id": 0, "tasks": ["1"]}, {"id": 1, "tasks": ["2.1", "3.1"]}, {"id": 2, "tasks": ["2.2", "3.2"]}, {"id": 3, "tasks": ["3.3"]}, {"id": 4, "tasks": ["4"]}, {"id": 5, "tasks": ["5.1"]}, {"id": 6, "tasks": ["5.2", "5.3"]}, {"id": 7, "tasks": ["6"]}, {"id": 8, "tasks": ["7"]}]}
```
