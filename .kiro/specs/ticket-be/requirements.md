# Requirements Document
## Introduction
Serverless backend for the banking helpdesk ticket SPA (`ticket-fe`), deployed to AWS ap-southeast-1 with plain CloudFormation. An API Gateway HTTP API sends every ticket request to one Lambda function through a Lambda proxy integration, and tickets persist in one DynamoDB table that uses single-table design and is never scanned. The SPA's in-memory Mock_API is replaced by a `fetch` client with the same exports, so the UI modules (`ui.js`, `app.js`) do not change. The API has no authentication in this release; stage throttling is the only guard. Reads use DynamoDB's default eventual consistency, so a ticket written moments ago may briefly be missing or stale in `GET` and list responses; writes stay safe because updates are conditional on `version`.

## Glossary
- **Ticket_API**: the API Gateway HTTP API (v2) and its stage.
- **Ticket_Function**: the single Lambda function that handles all ticket routes. Source in `infra/lambdas/tickets/`.
- **Ticket_Table**: the single DynamoDB table holding all items, with base keys `PK`/`SK` and one global secondary index `GSI1` (`GSI1PK`/`GSI1SK`).
- **Ticket_Stack**: the CloudFormation stack defined by `infra/template.yaml`.
- **Api_Client**: the browser module `js/api.js` that calls the Ticket_API with `fetch`.
- **Mock_API**: the in-memory ticket store and seed data that `ticket-fe` uses today (`js/api.js` store, `js/seed.js`), which this release replaces.
- **Ticket**: `id`, `title`, `description`, `category`, `sla`, `status`, `creator`, `resolver`, `createdDate`, `lastUpdatedDate`, `resolvedDate` (same shape as `ticket-fe`).
- **Ticket_Id**: `TCK-` followed by a 26-character ULID in Crockford base32 (e.g. `TCK-01JABCDEFGHJKMNPQRSTVWXYZ0`), generated only by the Ticket_Function.
- **Timestamp**: ISO 8601 UTC string with milliseconds.
- **Next_Token**: opaque, URL-safe cursor returned by the Ticket_API that identifies a position in the `createdDate` desc, `id` desc ordering; `null` means no further page.
- **Allowed_Origin**: an exact browser origin permitted by the Ticket_API CORS configuration. Defaults: `http://localhost:8080` and `https://ticket.viet.vn`.
- **Category**, **Status**, **SLA**, **User_List**: the fixed value sets defined in `js/constants.js`.

## Requirements

### Requirement 1: Infrastructure as code
**User Story:** As a platform engineer, I want the whole backend defined in one CloudFormation template, so that creation and changes are repeatable and reviewable.
#### Acceptance Criteria
1. THE Ticket_Stack SHALL define the Ticket_API, Ticket_Function, Ticket_Table, IAM role and log groups in `infra/template.yaml` using plain CloudFormation resource types without the SAM transform.
2. THE Ticket_Stack SHALL reference the Ticket_Function code by the relative local path `lambdas/tickets/`, so that `aws cloudformation package` zips and uploads it to an S3 artifact bucket.
3. THE Ticket_Stack SHALL expose parameters for the stage name, the Allowed_Origin list, and the stage throttling rate and burst limits.
4. THE Ticket_Stack SHALL output the Ticket_API invoke URL and the Ticket_Table name.
5. THE Ticket_Stack SHALL retain the Ticket_Table when the table is removed from the template or the stack is deleted.
6. THE Ticket_Stack SHALL deploy to the ap-southeast-1 Region by default, as documented in the root `README.md`.

### Requirement 2: Single-table data model without Scan
**User Story:** As a developer, I want ticket data stored with single-table design and key-based access only, so that read cost and latency stay predictable as data grows.
#### Acceptance Criteria
1. THE Ticket_Table SHALL store each Ticket as one item with `PK = TICKET#<Ticket_Id>`, `SK = TICKET` and `entityType = Ticket`.
2. THE Ticket_Table SHALL index each Ticket in `GSI1` with `GSI1PK = TICKETS` and `GSI1SK = <createdDate>#<Ticket_Id>`.
3. THE Ticket_Function SHALL access the Ticket_Table only with `GetItem`, `PutItem`, `DeleteItem` and `Query`.
4. THE Ticket_Function execution role SHALL NOT grant `dynamodb:Scan` or any DynamoDB action beyond those in 2.3, and SHALL scope them to the Ticket_Table and its `GSI1` index.
5. THE Ticket_Table SHALL use on-demand capacity and point-in-time recovery.
6. THE Ticket_API SHALL return Tickets as plain JSON objects without `PK`, `SK`, `GSI1PK`, `GSI1SK`, `entityType` or `version`.
7. THE Ticket_Table SHALL store an integer `version` attribute on each Ticket item, set to 1 on create and increased by 1 on each successful update.

### Requirement 3: One Lambda function behind a proxy integration
**User Story:** As a developer, I want one function to own all ticket CRUD, so that the ticket rules live in one place.
#### Acceptance Criteria
1. THE Ticket_API SHALL route `GET /tickets`, `POST /tickets`, `GET /tickets/{id}`, `PUT /tickets/{id}` and `DELETE /tickets/{id}` to the Ticket_Function through one `AWS_PROXY` integration with payload format version 2.0.
2. THE Ticket_Function SHALL select the operation from the request `routeKey`.
3. THE Ticket_Function SHALL run on the `nodejs24.x` runtime on `arm64`, using only the AWS SDK for JavaScript v3 included in the runtime and no other third-party packages.
4. THE Ticket_API SHALL be the only principal allowed to invoke the Ticket_Function, scoped to the Ticket_API ARN.
5. IF an unexpected error occurs, THEN THE Ticket_Function SHALL log the error and return status 500 with a generic message that contains no internal details.

### Requirement 4: List tickets
**User Story:** As an agent, I want to page through tickets newest first, so that I see recent work without loading everything.
#### Acceptance Criteria
1. WHEN `GET /tickets` is called, THE Ticket_Function SHALL query `GSI1` for `GSI1PK = TICKETS` in descending `GSI1SK` order and return status 200 with `{items, nextToken}`.
2. THE Ticket_Function SHALL return at most `limit` items per page, where `limit` defaults to 20 and must be an integer from 1 to 100.
3. WHEN more tickets exist after the returned page, THE Ticket_Function SHALL return a Next_Token that resumes strictly after the last returned ticket.
4. WHEN the returned page is the last page, THE Ticket_Function SHALL return `nextToken: null`.
5. WHEN a ticket that a Next_Token points to is deleted, THE Ticket_Function SHALL still resume from the same position in the ordering.
6. IF `limit` or `nextToken` is malformed, THEN THE Ticket_Function SHALL return status 400 with `{message, errors[]}`.

### Requirement 5: Create ticket
**User Story:** As an agent, I want new tickets saved permanently, so that every agent sees them.
#### Acceptance Criteria
1. WHEN `POST /tickets` is called with a valid body, THE Ticket_Function SHALL assign a new Ticket_Id, set `createdDate` and `lastUpdatedDate` to the current Timestamp, store the Ticket and return status 201 with the Ticket.
2. WHEN a ticket is created with `status` Resolved, THE Ticket_Function SHALL set `resolvedDate` to the current Timestamp; otherwise it SHALL set `resolvedDate` to `null`.
3. WHEN the `sla` or `status` key is absent from the request body, THE Ticket_Function SHALL default it to Low or Open respectively.
4. THE Ticket_Function SHALL ignore `id`, `createdDate`, `lastUpdatedDate`, `resolvedDate` and any unknown fields in the request body.
5. THE Ticket_Function SHALL store the item with the condition that no item with the same `PK` exists.

### Requirement 6: Get ticket
**User Story:** As an agent, I want to open the current version of a ticket, so that I act on up-to-date data.
#### Acceptance Criteria
1. WHEN `GET /tickets/{id}` is called for an existing ticket, THE Ticket_Function SHALL return status 200 with the Ticket.
2. IF the ticket does not exist or `id` is not a well-formed Ticket_Id, THEN THE Ticket_Function SHALL return status 404 with `{message}`.

### Requirement 7: Update ticket
**User Story:** As an agent, I want to edit a ticket safely, so that its record stays current and overlapping writes cannot corrupt it.
#### Acceptance Criteria
1. WHEN `PUT /tickets/{id}` is called with a valid body, THE Ticket_Function SHALL apply only `title`, `description`, `category`, `sla`, `status` and `resolver`, set `lastUpdatedDate` to the current Timestamp and return status 200 with the updated Ticket.
2. THE Ticket_Function SHALL keep `id`, `creator` and `createdDate` unchanged on update.
3. THE Ticket_Function SHALL allow a change from any Status to any other Status.
4. WHEN `status` becomes Resolved and the ticket had no `resolvedDate` or was not Resolved, THE Ticket_Function SHALL set `resolvedDate` to the current Timestamp.
5. WHEN `status` becomes Open or In Progress, THE Ticket_Function SHALL set `resolvedDate` to `null`.
6. IF the ticket does not exist, THEN THE Ticket_Function SHALL return status 404.
7. IF another write changes the ticket's `version` after the Ticket_Function reads the ticket and before it writes the update in the same request, THEN THE Ticket_Function SHALL return status 409 with `{message}` and SHALL NOT apply the update.
8. WHEN two clients submit updates to the same ticket in separate requests that do not overlap, THE Ticket_Function SHALL apply both in arrival order, so the later update's fields replace the earlier ones, except when its eventually consistent read returns a `version` older than the latest committed write; in that case the conditional write SHALL fail with status 409 (as in 7.7), SHALL NOT overwrite the newer data, and the client MAY retry.
9. WHEN `status` becomes Closed, THE Ticket_Function SHALL keep the existing `resolvedDate` unchanged.
10. IF the body of `PUT /tickets/{id}` contains none of `title`, `description`, `category`, `sla`, `status` and `resolver`, THEN THE Ticket_Function SHALL return status 400 with `{message: "No editable fields provided"}`, SHALL NOT read or write the Ticket_Table, and SHALL NOT change `lastUpdatedDate`.

### Requirement 8: Delete ticket
**User Story:** As an agent, I want to remove mistaken tickets permanently.
#### Acceptance Criteria
1. WHEN `DELETE /tickets/{id}` is called for an existing ticket, THE Ticket_Function SHALL remove the item regardless of Status and return status 204 with no body.
2. IF the ticket does not exist, THEN THE Ticket_Function SHALL return status 404.

### Requirement 9: Server-side validation
**User Story:** As a developer, I want the backend to enforce every ticket rule, so that invalid data cannot be stored by bypassing the UI.
#### Acceptance Criteria
1. THE Ticket_Function SHALL apply the same title, description, category, creator and resolver rules as `js/validation.js`, with the same field names and messages.
2. IF `category`, `status` or `sla` is not in its fixed value set, or `creator` or `resolver` is not in the User_List, THEN THE Ticket_Function SHALL reject the request.
3. IF the request body is not a JSON object, THEN THE Ticket_Function SHALL return status 400 with `{message}`.
4. IF validation fails, THEN THE Ticket_Function SHALL return status 400 with `{message: "Validation failed", errors: [{field, message}]}`.
5. WHEN validating an update, THE Ticket_Function SHALL validate the merged Ticket (stored values plus the applied fields).
6. IF `category`, `creator` or `resolver` is present and non-blank but outside its value set in 9.2, THEN THE Ticket_Function SHALL report that field with the message `<Label> is not a valid value.`, where `<Label>` is `Category`, `Creator` or `Resolver`.
7. IF `status` or `sla` in the Ticket being created (after the defaults in 5.3) or in the merged Ticket being updated is not in its value set, including `null` or an empty string, THEN THE Ticket_Function SHALL report that field with the message `Status is not a valid value.` or `SLA is not a valid value.`.
8. WHEN `resolver` in a create or update request is `null` or an empty string, THE Ticket_Function SHALL store `resolver` as `null`.

### Requirement 10: CORS
**User Story:** As a front-end developer, I want the SPA to call the API from local development and from the production domain only.
#### Acceptance Criteria
1. THE Ticket_API SHALL use the built-in HTTP API CORS configuration with the exact Allowed_Origin list from the stack parameter.
2. WHEN a request comes from an Allowed_Origin, THE Ticket_API SHALL return `Access-Control-Allow-Origin` with that origin, allow methods `GET`, `POST`, `PUT`, `DELETE`, allow header `content-type`, and set `Access-Control-Max-Age` to 3600.
3. WHEN a request comes from any other origin, THE Ticket_API SHALL NOT return `Access-Control-Allow-Origin`.
4. THE Ticket_Function SHALL NOT set any CORS response headers.

### Requirement 11: Protection and observability
**User Story:** As an operator, I want basic abuse limits and logs, so that a public API cannot run up cost unnoticed and failures can be traced.
#### Acceptance Criteria
1. THE Ticket_API stage SHALL apply default route throttling from the stack parameters (default rate 10 requests per second, burst 20).
2. THE Ticket_API stage SHALL write JSON access logs to a CloudWatch log group with 14-day retention.
3. THE Ticket_Function SHALL write JSON logs to a dedicated CloudWatch log group with 14-day retention.
4. THE Ticket_Stack SHALL NOT contain credentials or secrets.

### Requirement 12: Front-end integration
**User Story:** As an agent, I want the existing UI to work against the real backend, so that tickets persist and are shared.
#### Acceptance Criteria
1. THE Api_Client SHALL keep the exports `listTickets({limit, nextToken})`, `getTicket(id)`, `createTicket(input)`, `updateTicket(id, input)` and `deleteTicket(id)`.
2. THE Api_Client SHALL read the Ticket_API base URL from `js/config.js`.
3. IF the Ticket_API returns a non-2xx status, THEN THE Api_Client SHALL reject with an `ApiError` carrying `status`, `message` and, for 400, `errors[]`.
4. IF the network request fails, THEN THE Api_Client SHALL reject with an `ApiError` whose `status` is 0 and whose message tells the user the service is unreachable.
5. THE Api_Client SHALL URL-encode the ticket id and the list query parameters.
6. THE Api_Client SHALL NOT contain the Mock_API (the in-memory ticket store in `js/api.js` and the seed data in `js/seed.js`).
7. THE Ticket_Table SHALL start empty; no seed data is loaded.
