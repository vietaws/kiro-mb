# Tech

## Stack
- Frontend: vanilla HTML, CSS and ES modules (`type: module`). No framework, no bundler, no build step.
- Backend: one AWS Lambda (`nodejs24.x`, arm64, ES modules `.mjs`) behind an API Gateway HTTP API (v2).
- Data: one DynamoDB table, single-table design, `GSI1` for listing. Never use Scan. Allowed operations: `GetItem`, `PutItem`, `DeleteItem`, `Query`. Eventually consistent reads only.
- IaC: plain CloudFormation in `infra/template.yaml` (no SAM transform).
- Tests: Node built-in test runner (`node --test`) and `fast-check` for property tests. Tests run offline with a fake DynamoDB client and a stubbed `fetch`.

## Commands (run from repo root)
- `npm install`: install dev dependencies.
- `npm test`: run all tests.
- `node --test tests/backend/handler.test.js`: run one test file.
- `python3 -m http.server 8080`: serve the SPA locally (8080 is an allowed CORS origin).
- `aws cloudformation package --template-file infra/template.yaml --s3-bucket "$ARTIFACT_BUCKET" --output-template-file /tmp/ticket-be.packaged.yaml --region ap-southeast-1`: package the stack. Write output outside the repo. See README.md for deploy steps.

## Conventions
- Backend layering: `router` -> `service` -> `repository`. The service takes injected `repo`, `now` and `newId`, and imports no AWS SDK. Errors use `HttpError` from `errors.mjs`.
- Validation rules exist in both `js/validation.js` and `infra/lambdas/tickets/validation.mjs`. Keep them in parity (a property test checks this).
- `js/api.js` is a `fetch` client. Keep its exports stable so `ui.js` and `app.js` do not change.
- Pagination uses an opaque `nextToken`. The frontend keeps a token stack for Previous and Next.
- Data model details are in `docs/dynamodb-std.md`. Update that file when keys, indexes or IAM change.
- Keep source files under 500 lines.
- Secrets and account-specific values stay out of code and committed files.
- Write docs and commit messages in English. Do not add scripts that create AWS resources unless asked. Document steps in README.md instead.
