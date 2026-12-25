# Requirements Document
## Introduction
Frontend-only single-page app (vanilla HTML, CSS, JavaScript) for a banking helpdesk to manage tickets. A mock REST client stands in for a future API Gateway + Lambda + DynamoDB backend. SLA is informational only: no due-date calculation, breach check or timer.

## Glossary
- **Ticket_App**: the SPA: one ticket table plus create, view, edit and delete-confirm modals.
- **Mock_API**: in-memory REST-style client returning plain JSON after fake latency; data resets on page refresh.
- **Ticket**: `id`, `title`, `description`, `category`, `sla`, `status`, `creator`, `resolver`, `createdDate`, `lastUpdatedDate`, `resolvedDate`.
- **Ticket_Id**: `TCK-` plus a 4-digit zero-padded sequence (e.g. `TCK-0001`), generated only by the Mock_API.
- **Timestamp**: ISO 8601 UTC string, displayed in the browser's local time.
- **SLA**: priority label with hours: Critical 4h, High 8h, Medium 24h, Low 72h. Default Low.
- **Status**: Open, In Progress, Resolved, Closed. Default Open.
- **Category**: Accounts, Cards, Payments & Transfers, Digital Banking, Fraud & Security, Disputes & Chargebacks, Loans & Mortgages, Fees & Charges, KYC & Compliance, ATM & Branch, Other.
- **User_List**: fixed mock list of users that `creator` and `resolver` are chosen from.
- **Next_Token**: opaque cursor returned by the Mock_API that identifies a stable position in the `createdDate` and `id` ordering; `null` means no further page.

## Requirements

### Requirement 1: List tickets with pagination
**User Story:** As an agent, I want to page through tickets, so that I can see work without loading everything.
#### Acceptance Criteria
1. WHEN the Ticket_App loads, THE Ticket_App SHALL request the first page of up to 20 tickets, ordered by `createdDate` descending with `id` descending as the tie-breaker.
2. THE Ticket_App SHALL show `id`, `title`, `category`, `sla`, `status`, `resolver` and `lastUpdatedDate` per row.
3. WHEN the user selects Next, THE Ticket_App SHALL request the page for the last received Next_Token.
4. WHEN the user selects Previous, THE Ticket_App SHALL show the page for the prior Next_Token kept in a client-side token stack.
5. WHILE the current Next_Token is `null`, THE Ticket_App SHALL disable Next.
6. WHILE the first page is shown, THE Ticket_App SHALL disable Previous.
7. IF a page contains no tickets, THEN THE Ticket_App SHALL show an empty-state message.

### Requirement 2: Create ticket
**User Story:** As an agent, I want to log a ticket, so that customer issues are tracked.
#### Acceptance Criteria
1. WHEN the user opens the create modal, THE Ticket_App SHALL prefill `sla` with Low and `status` with Open.
2. IF `title` is empty or longer than 100 characters, THEN THE Ticket_App SHALL block saving and show an inline error.
3. IF `description` is empty or longer than 2000 characters, THEN THE Ticket_App SHALL block saving and show an inline error.
4. IF `category` or `creator` is not selected, THEN THE Ticket_App SHALL block saving and show an inline error.
5. WHEN a valid ticket is saved, THE Mock_API SHALL assign the next Ticket_Id and set `createdDate` and `lastUpdatedDate` to the current Timestamp.
6. WHEN a ticket is created, THE Ticket_App SHALL close the modal and reload the first page.

### Requirement 3: View and edit ticket
**User Story:** As an agent, I want to view and update a ticket, so that its record stays current.
#### Acceptance Criteria
1. WHEN the user selects a row, THE Ticket_App SHALL open the view modal with all Ticket fields and the SLA hours.
2. WHEN the user saves an edit, THE Ticket_App SHALL apply the same validation as Requirement 2.
3. WHEN an edit is saved, THE Mock_API SHALL set `lastUpdatedDate` to the current Timestamp.
4. THE Mock_API SHALL keep `id`, `creator` and `createdDate` unchanged on edit.
5. IF the ticket no longer exists, THEN THE Ticket_App SHALL show a non-blocking "ticket not found" toast and reload the current page at the same time, without waiting for the user to acknowledge it.

### Requirement 4: Status and resolver rules
**User Story:** As an agent, I want resolution dates kept consistent, so that reporting is accurate.
#### Acceptance Criteria
1. THE Ticket_App SHALL allow a change from any Status to any other Status.
2. IF `status` is set to Resolved without a `resolver`, THEN THE Ticket_App SHALL block saving and show an inline error.
3. WHEN `status` changes to Resolved, THE Mock_API SHALL set `resolvedDate` to the current Timestamp.
4. WHEN `status` changes from Resolved or Closed to Open or In Progress, THE Mock_API SHALL clear `resolvedDate`.

### Requirement 5: Delete ticket
**User Story:** As an agent, I want to remove a ticket, so that mistaken entries are gone.
#### Acceptance Criteria
1. WHEN the user selects Delete, THE Ticket_App SHALL ask for confirmation before calling the Mock_API.
2. WHEN deletion is confirmed, THE Mock_API SHALL permanently remove the ticket regardless of Status.
3. WHEN a ticket is deleted, THE Ticket_App SHALL reload the current page.

### Requirement 6: Mock API contract
**User Story:** As a developer, I want the mock to match the future REST API, so that the backend can replace it without UI changes.
#### Acceptance Criteria
1. THE Mock_API SHALL expose `listTickets({limit, nextToken})` returning `{items, nextToken}`, plus `getTicket`, `createTicket`, `updateTicket` and `deleteTicket`.
2. THE Mock_API SHALL return plain JSON objects, not DynamoDB-typed attributes.
3. IF a request fails validation, THEN THE Mock_API SHALL reject with status 400 and `{message, errors[]}`.
4. IF a ticket id is unknown, THEN THE Mock_API SHALL reject with status 404.
5. WHILE a Mock_API request is pending, THE Ticket_App SHALL show a loading indicator and disable the triggering action.
