# Design Document
## Overview
Serverless backend in ap-southeast-1: API Gateway HTTP API (v2) → one Lambda function (`AWS_PROXY`, payload 2.0) → one DynamoDB table using single-table design. Everything is defined in plain CloudFormation (`infra/template.yaml`) and deployed with `aws cloudformation package` + `deploy`. The SPA keeps its UI modules; only `js/api.js` changes from an in-memory mock to a `fetch` client with the same exports.

Key decisions:
- **No `Scan`.** Listing is a `Query` on `GSI1` with one partition (`TICKETS`) sorted by `createdDate#id`, which reproduces the mock's ordering and keyset pagination exactly. The IAM role does not grant `dynamodb:Scan`, so a stray `Scan` fails with `AccessDenied` (Req 2.3, 2.4).
- **Built-in HTTP API CORS.** API Gateway answers preflight `OPTIONS` and adds CORS headers itself; it ignores CORS headers returned by the integration, so the Lambda sets none. HTTP API CORS accepts only exact origins (or `*`, `https://*`, `http://*`), so origins are listed exactly in a parameter (Req 10). Source: [Configure CORS for HTTP APIs](https://docs.aws.amazon.com/apigateway/latest/developerguide/http-api-cors.html).
- **ULID ids** (`TCK-<26 chars>`): no counter item, no write contention, ids sort by creation time (Req 5.1).
- **Optimistic locking on update** with a numeric `version` condition, returning 409 when another write lands between this request's read and write (Req 2.7, 7.7). A number avoids false matches when two writes share a millisecond `lastUpdatedDate`. The client never sends or sees `version`, so edits from two tabs based on the same stale copy are last-write-wins in this release (Req 7.8).
- **Eventually consistent reads.** The repository uses DynamoDB's default read consistency and does not set `ConsistentRead`. `GSI1` reads are always eventually consistent, so a just-created ticket can be missing from the next list for a short time. A `GetItem` that lags a recent write returns an older `version`, so the conditional `replace` fails with 409 instead of overwriting newer data; a retry succeeds. This is accepted for helpdesk usage (Req 7.8). Source: [DynamoDB read consistency](https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/HowItWorks.ReadConsistency.html).
- **No authentication** in this release (Req 11). ⚠️ Anyone with the URL can read, change and delete tickets; do not store real customer data until auth is added.

## Architecture
```mermaid
flowchart LR
  FE["Browser SPA<br/>localhost:8080 / ticket.viet.vn<br/>js/api.js (fetch)"] -->|"HTTPS, CORS preflight answered by API GW"| APIGW["HTTP API (v2)<br/>named stage, auto-deploy<br/>CORS exact origins, throttling"]
  APIGW -->|"AWS_PROXY, payload 2.0"| L["Lambda: tickets<br/>nodejs24.x, arm64"]
  L -->|"GetItem / PutItem / DeleteItem / Query"| DDB[("DynamoDB: Ticket_Table<br/>PK/SK + GSI1")]
  L --> LG["CloudWatch Logs (function, JSON)"]
  APIGW --> AL["CloudWatch Logs (access, JSON)"]
```

Request flow: the browser sends a preflight for non-simple requests (`PUT`, `DELETE`, JSON `POST`). API Gateway answers it from the CORS configuration without invoking Lambda. The actual request goes to the Lambda; API Gateway adds `Access-Control-Allow-Origin` when the `Origin` header matches an Allowed_Origin.

### Repository layout
```
infra/
  template.yaml                 # CloudFormation (Req 1)
  lambdas/
    tickets/                    # zipped by `aws cloudformation package` (Req 1.2)
      index.mjs                 # Lambda handler: builds the SDK client, calls router
      router.mjs                # routeKey -> service call; HTTP mapping
      service.mjs               # ticket rules (ids, timestamps, resolvedDate, editable fields)
      repository.mjs            # DynamoDB key mapping, 5 operations, Next_Token codec
      validation.mjs            # server-side validation (copy of js/validation.js + enum checks)
      constants.mjs             # CATEGORIES, STATUSES, SLA_HOURS, USERS (copy of js/constants.js)
      errors.mjs                # HttpError(status, message, errors?)
      ulid.mjs                  # ULID generator (node:crypto)
js/
  config.js                     # API_BASE_URL (new)
  api.js                        # fetch client (rewritten)
tests/
  api.test.js                   # fetch-stubbed client tests (rewritten)
  validation.test.js            # unchanged
  backend/*.test.js             # Lambda unit tests with a fake DynamoDB client
  backend/properties/*.property.test.js  # fast-check property tests (Properties 1-3)
README.md                       # deploy / update / teardown steps
```

## Components and Interfaces

### API contract (Req 3.1, 4-8)
| Route | Request | Success | Errors |
|---|---|---|---|
| `GET /tickets` | query `limit` (1-100, default 20), `nextToken` | 200 `{items: Ticket[], nextToken: string\|null}` | 400 |
| `POST /tickets` | JSON body: `title, description, category, sla?, status?, creator, resolver?` | 201 `Ticket` | 400 |
| `GET /tickets/{id}` | — | 200 `Ticket` | 404 |
| `PUT /tickets/{id}` | JSON body: at least one of `title, description, category, sla, status, resolver` | 200 `Ticket` | 400, 404, 409 |
| `DELETE /tickets/{id}` | — | 204, no body | 404 |

All responses carry `content-type: application/json` (except 204). Error body: `{message}` or, for validation, `{message: "Validation failed", errors: [{field, message}]}`. Any status 500 returns `{message: "Internal server error"}`.

### `index.mjs`
- Creates `DynamoDBDocumentClient.from(new DynamoDBClient({}))` once per execution environment (outside the handler) with `marshallOptions.removeUndefinedValues = true`.
- `export const handler = (event) => route(event, { repo: createRepository({ client, tableName: process.env.TABLE_NAME }), now, newId })`.
- The only file that imports `@aws-sdk/*`; every other module receives dependencies, so unit tests need no SDK.

### `router.mjs` — `route(event, deps) -> {statusCode, headers, body}`
- Switches on `event.routeKey` (`"GET /tickets"`, `"POST /tickets"`, `"GET /tickets/{id}"`, `"PUT /tickets/{id}"`, `"DELETE /tickets/{id}"`); anything else → 404.
- Body: decodes base64 when `event.isBase64Encoded`; `JSON.parse` failure or a non-object (array, null, primitive) → 400 `{message: "Request body must be a JSON object"}` (Req 9.3).
- `limit`: absent → 20; must match `^\d+$` and be 1-100, else 400 with `errors: [{field: "limit", ...}]` (Req 4.2, 4.6).
- `id` path parameter: must match `^TCK-[0-9A-HJKMNP-TV-Z]{26}$`, else 404 without touching DynamoDB (Req 6.2).
- Maps `HttpError` to its status; any other error → `console.error` + 500 generic (Req 3.5).
- Sets no `Access-Control-*` headers (Req 10.4).

### `service.mjs` — ticket rules (ported from the Mock_API)
- `list({limit, nextToken})` → `repo.list`.
- `create(input)`: picks `title, description, category, sla, status, creator, resolver`; `sla` and `status` default to `'Low'` and `'Open'` only when the key is absent (`'sla' in input ? input.sla : 'Low'`), so an explicit `null` or `''` reaches validation and is rejected (Req 5.3, 9.7); `resolver` `null`, `''` or absent → `null` (Req 9.8); validates; `id = 'TCK-' + newId()`; `createdDate = lastUpdatedDate = now()`; `resolvedDate = status === 'Resolved' ? now : null`; `repo.put` (Req 5).
- `get(id)` → `repo.get` or 404; returns `ticket` only.
- `update(id, input)`: if none of `EDITABLE_FIELDS` is a key of `input`, throw `HttpError(400, 'No editable fields provided')` before any DynamoDB call (Req 7.10); then `{ticket: existing, version} = repo.get(id)` or 404; merge only `EDITABLE_FIELDS = [title, description, category, sla, status, resolver]` present in `input`; normalize a `''` or `null` `resolver` to `null` (Req 9.8); keep `id, creator, createdDate`; validate the merged ticket (Req 9.5); apply `resolvedDate` rules (Req 7.4, 7.5; Closed keeps the existing value, as in the mock; Req 7.9); set `lastUpdatedDate = now()`; `repo.replace(merged, version)` (Req 7).
- `remove(id)` → `repo.delete` (404 if absent).
- `now()` and `newId()` are injected for deterministic tests.

### `repository.mjs` — `createRepository({client, tableName})`
| Method | DynamoDB call | Condition / options |
|---|---|---|
| `get(id)` | `GetCommand {Key: {PK, SK}}` | returns `{ticket, version}` or `null` |
| `put(ticket)` | `PutCommand` with `version: 1` | `attribute_not_exists(PK)` (Req 2.7, 5.5) |
| `replace(ticket, expectedVersion)` | `PutCommand` (full item, `version: expectedVersion + 1`) | `attribute_exists(PK) AND version = :prev`; `ConditionalCheckFailed` → re-`get`: missing → 404, else 409 (Req 2.7, 7.6, 7.7) |
| `delete(id)` | `DeleteCommand` | `attribute_exists(PK)`; failure → 404 (Req 8.2) |
| `list({limit, nextToken})` | `QueryCommand` on `GSI1` | `KeyConditionExpression: GSI1PK = :pk`, `ScanIndexForward: false`, `Limit: limit + 1`, `ExclusiveStartKey` from token |

`replace` uses a conditional `PutCommand` instead of `UpdateCommand` because the service already holds the full merged item; it is still a key-based single-item write, and `GSI1SK` never changes because `createdDate` and `id` are immutable.

List pagination (Req 4.3-4.5):
- Query `limit + 1` items. If more than `limit` come back, return the first `limit` and build `nextToken` from the last returned item; otherwise `nextToken = null`. This avoids DynamoDB's `LastEvaluatedKey` on an exact last page, which would produce an empty extra page.
- If DynamoDB returns `LastEvaluatedKey` with ≤ `limit` items (1 MB page cap), continue querying from it until `limit + 1` items or the end are reached.
- Next_Token = base64url(JSON `{v: 1, k: GSI1SK}`). Decoding rebuilds `ExclusiveStartKey = {GSI1PK: 'TICKETS', GSI1SK: k, PK: 'TICKET#' + id, SK: 'TICKET'}` where `id` is the suffix after the last `#`. Any decode failure, wrong version, or `k` not matching `^<ISO>#TCK-<ULID>$` → 400 `nextToken`. Because `ExclusiveStartKey` only names a position, a deleted ticket still works as a cursor (Req 4.5).
- Item ↔ Ticket mapping lives in `toItem` / `toTicket`; `toTicket` drops key attributes, `entityType` and `version` (Req 2.6).

### `validation.mjs` (Req 9)
- Same rules and messages as `js/validation.js` for `title` (1-100), `description` (1-2000), `category`, `creator`, and `resolver` when Resolved.
- Additional server checks: `title`/`description` must be strings; `category ∈ CATEGORIES`, `status ∈ STATUSES`, `sla ∈ keys(SLA_HOURS)`, `creator ∈ USERS.id`, `resolver ∈ USERS.id` or `null`.
- `category`, `creator` and `resolver` value checks run only when the field is present and non-blank, so a blank `category` or `creator` keeps the shared "is required" message and a blank `resolver` falls through to the shared Resolved rule. A non-blank value outside its set gets `Category is not a valid value.`, `Creator is not a valid value.` or `Resolver is not a valid value.` (Req 9.6).
- `status` and `sla` have no shared "is required" rule, so their value checks always run on the ticket being validated (after create defaults, or after the update merge). `null`, `''` and any other out-of-set value get `Status is not a valid value.` or `SLA is not a valid value.` (Req 9.7).
- Returns `{field: message}`; the service converts a non-empty result into `HttpError(400, 'Validation failed', errors[])`.

Sharing decision (copy + parity test, not import):

| | Copy into the Lambda + parity test (chosen) | Import `js/validation.js` from the Lambda |
|---|---|---|
| Packaging | Works: `package` zips only `lambdas/tickets/` | Breaks: files outside the zipped folder are not included |
| Coupling | Front end and backend deploy independently | Backend depends on front-end layout |
| Drift | A test fails when shared fixtures give different results | None |

Scenarios: adding server-only enum checks changes only the Lambda copy; hosting the SPA on `ticket.viet.vn` ships no backend files.

### `ulid.mjs`
`ulid(nowMs = Date.now())`: 48-bit time (10 chars) + 80 random bits from `crypto.getRandomValues` (16 chars), Crockford base32 alphabet `0123456789ABCDEFGHJKMNPQRSTVWXYZ`. Ids from different milliseconds sort by time; ordering inside one millisecond is random, which is acceptable because ordering uses `createdDate#id`.

### CloudFormation (`infra/template.yaml`)
| Logical id | Type | Key properties |
|---|---|---|
| Parameters | — | `StageName` (default `dev`), `AllowedOrigins` (`CommaDelimitedList`, default `http://localhost:8080,https://ticket.viet.vn`), `ThrottleRateLimit` (10), `ThrottleBurstLimit` (20), `LogRetentionDays` (14) |
| `TicketTable` | `AWS::DynamoDB::Table` | `BillingMode: PAY_PER_REQUEST`; attributes `PK, SK, GSI1PK, GSI1SK` (S); `GSI1` with `Projection: ALL`; `PointInTimeRecoverySpecification` enabled; SSE default; `DeletionPolicy: Retain`, `UpdateReplacePolicy: Retain` (Req 1.5, 2.5) |
| `TicketFunctionLogGroup` | `AWS::Logs::LogGroup` | `RetentionInDays: !Ref LogRetentionDays` |
| `ApiAccessLogGroup` | `AWS::Logs::LogGroup` | same retention |
| `TicketFunctionRole` | `AWS::IAM::Role` | Trust `lambda.amazonaws.com`; inline policy: `dynamodb:GetItem, PutItem, DeleteItem, Query` on `!GetAtt TicketTable.Arn` and `!Sub '${TicketTable.Arn}/index/GSI1'`; `logs:CreateLogStream, logs:PutLogEvents` on `TicketFunctionLogGroup` only. No managed policies, no `Scan` (Req 2.4) |
| `TicketFunction` | `AWS::Lambda::Function` | `Code: lambdas/tickets/`; `Handler: index.handler`; `Runtime: nodejs24.x`; `Architectures: [arm64]`; `MemorySize: 256`; `Timeout: 8`; `Environment.TABLE_NAME`; `LoggingConfig: {LogFormat: JSON, LogGroup: !Ref TicketFunctionLogGroup}` |
| `HttpApi` | `AWS::ApiGatewayV2::Api` | `ProtocolType: HTTP`; `CorsConfiguration: {AllowOrigins: !Ref AllowedOrigins, AllowMethods: [GET, POST, PUT, DELETE], AllowHeaders: [content-type], MaxAge: 3600, AllowCredentials: false}` (Req 10) |
| `TicketIntegration` | `AWS::ApiGatewayV2::Integration` | `IntegrationType: AWS_PROXY`; `IntegrationUri: !GetAtt TicketFunction.Arn`; `PayloadFormatVersion: '2.0'`; `TimeoutInMillis: 10000` |
| `Route*` (5) | `AWS::ApiGatewayV2::Route` | `RouteKey` per API contract; `Target: !Sub integrations/${TicketIntegration}`; `AuthorizationType: NONE` |
| `ApiStage` | `AWS::ApiGatewayV2::Stage` | `StageName: !Ref StageName`; `AutoDeploy: true`; `DefaultRouteSettings: {ThrottlingRateLimit, ThrottlingBurstLimit}`; `AccessLogSettings` (JSON: requestId, ip, routeKey, status, latency, integrationError) (Req 11) |
| `TicketFunctionPermission` | `AWS::Lambda::Permission` | `Principal: apigateway.amazonaws.com`; `SourceArn: !Sub arn:${AWS::Partition}:execute-api:${AWS::Region}:${AWS::AccountId}:${HttpApi}/*/*` (Req 3.4) |
| Outputs | — | `ApiUrl: !Sub https://${HttpApi}.execute-api.${AWS::Region}.amazonaws.com/${StageName}`, `TableName` |

No `OPTIONS` routes are defined: with CORS configured, API Gateway answers preflight requests itself.

The function timeout (8 s) is shorter than the integration timeout (10 s), so a slow invocation ends inside Lambda and returns the logged 500 instead of an API Gateway 503 (Req 3.5).

### Front end
- `js/config.js`: `export const API_BASE_URL = 'https://<api-id>.execute-api.ap-southeast-1.amazonaws.com/dev';` (filled from the `ApiUrl` output; no trailing slash).
- `js/api.js`:
  - `request(method, path, body?)` → `fetch(API_BASE_URL + path, {method, headers: body ? {'content-type': 'application/json'} : {}, body: JSON.stringify(body)})`.
  - 204 → `undefined`; 2xx → parsed JSON; non-2xx → `ApiError(status, body.message ?? statusText, body.errors)`; `fetch` rejection → `ApiError(0, 'Cannot reach the ticket service. Check your connection and try again.')` (Req 12.3, 12.4).
  - `listTickets({limit, nextToken})` builds `URLSearchParams` (omits `nextToken` when null); id paths use `encodeURIComponent(id)` (Req 12.5).
  - Same exports as today; `app.js` and `ui.js` are unchanged (Req 12.1). `ui.js` already reads `err.errors[]` for 400 and `app.js` already branches on `err.status` 400/404; a 409 falls through to the existing generic error toast with the server message.

## Data Models
Ticket item in `Ticket_Table`:
```json
{
  "PK": "TICKET#TCK-01JABCDEFGHJKMNPQRSTVWXYZ0",
  "SK": "TICKET",
  "GSI1PK": "TICKETS",
  "GSI1SK": "2025-03-01T10:00:00.000Z#TCK-01JABCDEFGHJKMNPQRSTVWXYZ0",
  "entityType": "Ticket",
  "id": "TCK-01JABCDEFGHJKMNPQRSTVWXYZ0",
  "title": "Card declined abroad",
  "description": "Customer card was declined at an overseas merchant.",
  "category": "Cards",
  "sla": "Low",
  "status": "Open",
  "creator": "u1",
  "resolver": null,
  "createdDate": "2025-03-01T10:00:00.000Z",
  "lastUpdatedDate": "2025-03-01T10:00:00.000Z",
  "resolvedDate": null,
  "version": 1
}
```

Access patterns:
| # | Pattern | Operation | Key condition |
|---|---|---|---|
| AP1 | Get ticket by id | `GetItem` | `PK = TICKET#<id>`, `SK = TICKET` |
| AP2 | List tickets newest first, paged | `Query` on `GSI1` | `GSI1PK = TICKETS`, descending, `ExclusiveStartKey` |
| AP3 | Create ticket | `PutItem` | `attribute_not_exists(PK)` |
| AP4 | Update ticket | `GetItem` + conditional `PutItem` | `version = :prev` |
| AP5 | Delete ticket | `DeleteItem` | `attribute_exists(PK)` |

`SK = TICKET` leaves room for future item types under the same partition (e.g. `COMMENT#<ts>`, `AUDIT#<ts>`) without a new table.

Scale note: `GSI1PK = TICKETS` puts every ticket in one index partition. That is fine for helpdesk volume; if index write throughput ever approaches per-partition limits, shard the key (e.g. `TICKETS#<yyyy-mm>`) and query shards in order.

## Correctness Properties
The three properties below run under `node:test` with [`fast-check`](https://fast-check.dev/) (5.x) as the only devDependency, at `numRuns: 100` minimum. `fast-check` stays out of `infra/lambdas/tickets/`, so the Lambda package still has no third-party code (Req 3.3). Each property has one test file under `tests/backend/properties/`. All other acceptance criteria are covered by the example, edge-case and smoke tests in the Testing Strategy.

Generators shared by the properties:
- `ticketSetArb`: 0-120 Tickets with valid fields; `createdDate` drawn from a small pool of Timestamps so ties on `createdDate` are common, ids from `ulid()` over arbitrary millisecond values.
- `gsi1skArb`: `<ISO Timestamp>#TCK-<26 Crockford chars>`.
- `validationInputArb`: objects whose `title`/`description` are strings around the 0/1/100/101 and 0/1/2000/2001 boundaries or non-strings (`undefined`, `null`, numbers, arrays); `category`/`creator`/`resolver` blank (`undefined`, `null`, `''`) or in their value sets; `status` and `sla` in their value sets.

### Property 1: Next_Token round trip
*For all* valid `GSI1SK` values `k`, decoding `encodeToken(k)` returns `ExclusiveStartKey = {GSI1PK: 'TICKETS', GSI1SK: k, PK: 'TICKET#' + id(k), SK: 'TICKET'}`, and the token contains only URL-safe base64 characters.

**Validates: Requirements 4.3**

### Property 2: Page walk returns every ticket exactly once in order
*For all* ticket sets from `ticketSetArb`, every `limit` in 1-100, every fake page cap (items per DynamoDB response, simulating the 1 MB limit) in 1-150, and every optional deletion of the cursor ticket between two page fetches: following `nextToken` from the first page until `null` returns each remaining ticket exactly once, in `createdDate` desc, `id` desc order; every page has at most `limit` items; and no page after the first is empty.

**Validates: Requirements 4.1, 4.2, 4.3, 4.4, 4.5**

### Property 3: Validation parity with the front end
*For all* inputs from `validationInputArb`, `validation.mjs` returns exactly the same `{field: message}` map as `js/validation.js`.

**Validates: Requirements 9.1**

## Error Handling
| Case | Ticket_Function | Api_Client / Ticket_App |
|---|---|---|
| Invalid body, enum or length | 400 `{message, errors[]}` | inline field errors, modal stays open |
| Body not JSON object | 400 `{message}` | form-level error |
| `PUT` body has no editable field | 400 `{message: "No editable fields provided"}`, no DynamoDB call (Req 7.10) | form-level error |
| Bad `limit` / `nextToken` | 400 `{message, errors[]}` | toast "Could not load tickets" |
| Unknown or malformed id | 404 `{message}` | toast "Ticket not found" + reload current page |
| Concurrent write during the request | 409 `{message}` | generic error toast, modal stays open |
| Stale edit from another tab (no overlap) | 200; later save wins (Req 7.8) | — |
| Read lags a recent write | `PUT`: 409 `{message}`, nothing overwritten; `GET`/list: briefly stale or missing data; a retry or reload resolves it (Req 7.8) | generic error toast on 409; data appears on next load |
| Unknown route | 404 (API Gateway) | — |
| Throttled | 429 (API Gateway) | generic error toast |
| Unexpected error | 500 `{message: "Internal server error"}`, full error in logs | generic error toast |
| Network failure / CORS block | — | `ApiError(0, ...)` toast |
| Origin not allowed | no `Access-Control-Allow-Origin`; browser blocks | network failure path |

## Testing Strategy
Example and edge-case tests use `node:test`; the three properties above use `fast-check` (devDependency only). Backend modules are tested through dependency injection with a fake Document Client, so tests run offline.

- `tests/backend/fake-ddb.js`: in-memory fake implementing `send()` for `GetCommand`, `PutCommand`, `DeleteCommand`, `QueryCommand` (GSI1 descending order, `Limit`, `ExclusiveStartKey`, `LastEvaluatedKey`, a configurable page cap that simulates the 1 MB response limit, conditional expressions used by the repository). It matches commands by constructor name and **throws on `ScanCommand`** or any unknown command.
- `tests/backend/properties/*.property.test.js`: Properties 1-3, one file each, `numRuns >= 100`, each test titled with its property number.
- `ulid.test.js`: length 26, alphabet, time prefix ordering, 10 000 unique ids.
- `validation.test.js` (backend): enums, users, `<Label> is not a valid value.` messages, blank `category`/`creator` keep the "is required" message, `status`/`sla` `null` and `''` rejected (Req 9.7). Length boundaries and type handling for shared rules are covered by Property 3.
- `repository.test.js`: key mapping, key attributes and `version` stripped, `put` writes `version: 1`, `replace` writes `version + 1`, stale `version` → 409, 45 tickets paged 20/20/5 and 40 → 2 pages as readable anchors for Property 2, tampered or wrong-version token → 400, conditional failures → 404/409.
- `handler.test.js`: payload 2.0 event fixtures for every route and status (200/201/204/400/404/409/500), bad JSON, base64 bodies, `limit` bounds, immutable fields ignored, `sla`/`status` defaults only when absent, explicit `null`/`''` `sla`/`status` → 400, `''` resolver stored as `null`, full 4×4 status transition table for `resolvedDate` (including Closed keeping the existing value), `PUT` with `{}` or only unknown fields → 400 with no DynamoDB call and `lastUpdatedDate` unchanged, two sequential updates both applied with the later fields winning, no `version` and no `Access-Control-*` headers on any response.
- `no-scan.test.js`: static check that no file under `infra/lambdas` references `Scan`, and that `infra/template.yaml` does not contain `dynamodb:Scan` or `dynamodb:*`.
- `template.test.js`: text checks on `infra/template.yaml` (no YAML dependency): five route keys present, `PayloadFormatVersion: '2.0'`, `AllowOrigins: !Ref AllowedOrigins`, `Code: lambdas/tickets/`, `DeletionPolicy: Retain`.
- `tests/api.test.js` (front end): stubs `globalThis.fetch`; checks URL, method, headers and body per export; `nextToken` omitted when null and encoded when present; 201/200/204 handling; 400 keeps `errors[]`; 404/409 keep `status`; network failure → status 0.
- Infrastructure: `aws cloudformation validate-template`, and `cfn-lint` when installed.
- Post-deploy smoke checks (manual, in `README.md`): `curl` CRUD; preflight from `http://localhost:8080` and `https://ticket.viet.vn` returns the origin; preflight from `https://evil.example` returns no `Access-Control-Allow-Origin`; burst triggers 429; UI create/edit/delete/paging from `http://localhost:8080`; data persists across refresh.

## Future Considerations
Outside this release:
- Authentication (Cognito JWT authorizer) and role-based authorization before any real customer data is stored.
- Stale-edit detection across clients: return `version` to the client and send it back on `PUT`, so a save based on an old copy gets 409.
- Audit history and comments as additional item types under the ticket partition.
- Filtering by status or category via additional GSIs (still no `Scan`).
