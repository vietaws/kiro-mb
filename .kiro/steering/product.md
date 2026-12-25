# Product

Helpdesk Tickets: a banking helpdesk ticket SPA with a serverless REST API on AWS.

- Users list (paginated, newest first), view, create, edit and delete tickets.
- Ticket fields: `id` (`TCK-` + 26-char ULID), `title`, `description`, `category`, `sla`, `status`, `creator`, `resolver`, `createdDate`, `lastUpdatedDate`, `resolvedDate`.
- Allowed Category, Status, SLA and user values are fixed sets in `js/constants.js`.
- Updates use optimistic concurrency on `version`.
- The API has no authentication in this release. Do not add real customer data or assume auth exists.
- Default AWS region: ap-southeast-1 (Singapore).
- Feature intent lives in the Kiro specs under `.kiro/specs/ticket-fe` and `.kiro/specs/ticket-be` (requirements, design, tasks).
