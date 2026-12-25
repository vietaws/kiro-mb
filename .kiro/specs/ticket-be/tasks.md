# Implementation Plan
## Overview
Build the Lambda test-first from the inside out (`ulid`, `validation`, `repository`, `service`/`router`/handler), then the CloudFormation template and deployment guide, then swap the front-end mock for the `fetch` client. All unit tests run offline with a fake DynamoDB client; AWS is touched only in the deploy and smoke-check tasks.

## Tasks
- [x] 1. Scaffold `infra/lambdas/tickets/` with `constants.mjs` (copy of `js/constants.js`) and `errors.mjs` (`HttpError`), add `fast-check` (5.x) as a devDependency in `package.json`, and write `tests/backend/fake-ddb.js` (Get/Put/Delete/Query fake with a configurable per-response page cap that returns `LastEvaluatedKey`; throws on `ScanCommand` and unknown commands)
  - _Requirements: 2.3, 3.3, 9.2_
- [x] 2. ULID and validation
  - [x] 2.1 Write `tests/backend/ulid.test.js` and `tests/backend/validation.test.js` first (length/alphabet/ordering/uniqueness; enums, User_List, `<Label> is not a valid value.` messages, blank `category`/`creator` keep "is required", `status`/`sla` `null` and `''` rejected)
    - _Requirements: 5.1, 9.2, 9.6, 9.7_
  - [x] 2.2 Implement `ulid.mjs` (`node:crypto`, Crockford base32) and `validation.mjs`
    - _Requirements: 5.1, 9.1, 9.2, 9.4, 9.6, 9.7_
  - [x] 2.3 Write property test `tests/backend/properties/validation-parity.property.test.js` for Property 3: Validation parity with the front end (`validationInputArb`, `numRuns >= 100`)
    - **Property 3: Validation parity with the front end**
    - **Validates: Requirements 9.1**
- [x] 3. Repository
  - [x] 3.1 Write `tests/backend/repository.test.js` first (key mapping, key attributes and `version` stripped, `put` writes `version: 1`, `replace` writes `version + 1`, stale `version` → 409, 20/20/5 and 40 → 2 pages as anchors, tampered or wrong-version token 400, conditional put/replace/delete → 404/409)
    - _Requirements: 2.1, 2.2, 2.6, 2.7, 4.1-4.6, 5.5, 7.6, 7.7, 8.2_
  - [x] 3.2 Implement `repository.mjs` with injected client: `get` (returns `{ticket, version}`), `put`, `replace` (`version = :prev` condition), `delete`, `list` (GSI1 `Query`, `Limit + 1`, `LastEvaluatedKey` continuation, versioned base64url Next_Token)
    - _Requirements: 2.1-2.3, 2.6, 2.7, 4.1-4.6, 5.5, 7.6, 7.7, 8.1, 8.2_
  - [x] 3.3 Write property test `tests/backend/properties/next-token.property.test.js` for Property 1: Next_Token round trip (`gsi1skArb`, `numRuns >= 100`)
    - **Property 1: Next_Token round trip**
    - **Validates: Requirements 4.3**
  - [x] 3.4 Write property test `tests/backend/properties/page-walk.property.test.js` for Property 2: Page walk returns every ticket exactly once in order (`ticketSetArb`, `limit` 1-100, page cap 1-150, optional cursor deletion, `numRuns >= 100`)
    - **Property 2: Page walk returns every ticket exactly once in order**
    - **Validates: Requirements 4.1, 4.2, 4.3, 4.4, 4.5**
- [x] 4. Service, router and handler
  - [x] 4.1 Write `tests/backend/handler.test.js` first with payload 2.0 event fixtures (every route and status 200/201/204/400/404/409/500, bad JSON, base64 body, `limit` bounds, malformed id, `sla`/`status` defaults only when the key is absent, explicit `null`/`''` `sla`/`status` → 400, `''` resolver stored as `null`, immutable and unknown fields ignored, 4×4 status transition table for `resolvedDate` (including Closed keeping the existing value), `PUT` with `{}` or only unknown fields → 400 with no DynamoDB call, merged-ticket validation, two sequential updates both applied with the later fields winning, no `version` and no `Access-Control-*` headers in responses)
    - _Requirements: 2.6, 3.2, 3.5, 4.2, 4.6, 5.1-5.4, 6.1, 6.2, 7.1-7.10, 8.1, 8.2, 9.3-9.5, 9.7, 9.8, 10.4_
  - [x] 4.2 Implement `service.mjs` (ported Mock_API rules with injected `now`/`newId`, key-absent defaults for `sla`/`status`, `resolver` normalization, passes the read `version` to `repo.replace`) and `router.mjs` (`routeKey` dispatch, body/limit/id parsing, `HttpError` mapping, generic 500)
    - _Requirements: 3.2, 3.5, 4.2, 5.1-5.4, 6.1, 6.2, 7.1-7.5, 7.8-7.10, 8.1, 9.3-9.5, 9.7, 9.8, 10.4_
  - [x] 4.3 Implement `index.mjs`: create the Document Client once from the runtime-included AWS SDK v3, read `TABLE_NAME`, call `route`
    - _Requirements: 3.3_
  - [x] 4.4 Write `tests/backend/no-scan.test.js` (no `Scan` reference under `infra/lambdas`)
    - _Requirements: 2.3_
- [x] 5. Checkpoint: `npm test` passes (backend example and property tests plus existing `tests/validation.test.js`)
- [x] 6. CloudFormation template
  - [x] 6.1 Write `tests/backend/template.test.js` first (five route keys, `PayloadFormatVersion: '2.0'`, `AllowOrigins: !Ref AllowedOrigins`, `Code: lambdas/tickets/`, `DeletionPolicy: Retain`, no `dynamodb:Scan` or `dynamodb:*`)
    - _Requirements: 1.1, 1.2, 1.5, 2.4, 3.1, 10.1_
  - [x] 6.2 Write `infra/template.yaml`: parameters, `TicketTable` (on-demand, GSI1, PITR, Retain), log groups, least-privilege role, function (`nodejs24.x`, arm64, `Timeout: 8`, JSON logging), HTTP API with CORS, `AWS_PROXY` 2.0 integration (`TimeoutInMillis: 10000`), five routes, throttled stage with access logs, scoped invoke permission, outputs; validate with `aws cloudformation validate-template` (and `cfn-lint` if installed)
    - _Requirements: 1.1-1.5, 2.4, 2.5, 3.1, 3.3, 3.4, 10.1-10.3, 11.1-11.4_
- [x] 7. Write root `README.md`: prerequisites, one-time S3 artifact bucket in ap-southeast-1, `aws cloudformation package` (output template outside the repo), `aws cloudformation deploy --capabilities CAPABILITY_IAM`, setting `js/config.js` from `ApiUrl`, serving the SPA on port 8080, updating allowed origins, teardown (table retained), and the smoke checklist
  - _Requirements: 1.2, 1.4, 1.6, 10.1, 12.2_
- [x] 8. Front-end `fetch` client
  - [x] 8.1 Rewrite `tests/api.test.js` first with a stubbed `globalThis.fetch` (URL/method/headers/body per export, `nextToken` omitted or encoded, 201/200/204, 400 keeps `errors[]`, 404/409 keep `status`, network failure → status 0)
    - _Requirements: 12.1, 12.3, 12.4, 12.5_
  - [x] 8.2 Add `js/config.js`, rewrite `js/api.js` with the same exports and `ApiError`, delete `js/seed.js` and `tests/seed.test.js`, update the `package.json` description
    - _Requirements: 12.1-12.7_
- [x] 9. Checkpoint: `npm test` passes
- [~] 10. Deploy the Ticket_Stack to ap-southeast-1 and set `js/config.js` (ask the user for approval and the artifact bucket name before running `deploy`)
  - _Requirements: 1.2, 1.4, 1.6_
- [ ]* 11. Run the post-deploy smoke checklist: `curl` CRUD; preflight from both Allowed_Origins returns the origin and from `https://evil.example` returns none; burst returns 429; UI create/edit/delete/paging from `http://localhost:8080`; data persists after refresh; confirm no `Scan` in CloudWatch metrics
  - _Requirements: 2.3, 3.1, 4.1, 5.1, 6.1, 7.1, 8.1, 10.2, 10.3, 11.1, 12.2, 12.7_

## Notes
- The Lambda uses the AWS SDK v3 included in the `nodejs24.x` runtime, so `infra/lambdas/tickets/` has no `node_modules`. Only `index.mjs` imports the SDK; tests never load it. `fast-check` is a root devDependency used only by tests.
- `aws cloudformation package` resolves `Code: lambdas/tickets/` relative to `infra/template.yaml`. Write the packaged template to a temp path (e.g. `/tmp/ticket-be.packaged.yaml`) to keep the repo root clean.
- The API has no authentication. Do not load real customer data.
- Edits from two tabs based on the same loaded copy are last-write-wins in this release (Req 7.8); 409 only covers writes that overlap inside one request.
- Adding an Allowed_Origin is a stack update with a new `AllowedOrigins` parameter value; no code change.
- Housekeeping after deploy (documentation only, not a task): point `.kiro/specs/ticket-fe/design.md` Future Considerations to this spec for the backend item.

## Task Dependency Graph
```json
{"waves": [{"id": 0, "tasks": ["1"]}, {"id": 1, "tasks": ["2.1", "3.1", "8.1"]}, {"id": 2, "tasks": ["2.2", "3.2", "8.2"]}, {"id": 3, "tasks": ["2.3", "3.3", "3.4", "4.1", "4.4"]}, {"id": 4, "tasks": ["4.2"]}, {"id": 5, "tasks": ["4.3"]}, {"id": 6, "tasks": ["5"]}, {"id": 7, "tasks": ["6.1"]}, {"id": 8, "tasks": ["6.2"]}, {"id": 9, "tasks": ["7", "9"]}, {"id": 10, "tasks": ["10"]}, {"id": 11, "tasks": ["11"]}]}
```
