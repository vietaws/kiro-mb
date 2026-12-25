# Structure

```
index.html, css/styles.css   SPA shell and styles
js/                          Frontend ES modules
  app.js                     State, events, pagination token stack
  ui.js                      DOM rendering, modals, toasts
  api.js                     fetch client for the REST API
  validation.js              Client-side validation
  constants.js, config.js    Fixed value sets, page size, API base URL
infra/
  template.yaml              CloudFormation: API, Lambda, DynamoDB, IAM, logs
  lambdas/tickets/           Lambda source (.mjs)
    index.mjs                Handler entry
    router.mjs               Route matching
    service.mjs              Ticket business rules
    repository.mjs           DynamoDB access and key mapping
    validation.mjs, errors.mjs, constants.mjs, ulid.mjs
tests/
  *.test.js                  Frontend tests (api, validation)
  backend/                   Backend unit tests, fake-ddb.js, template and no-scan checks
  backend/properties/        fast-check property tests
docs/                        Standards and Kiro guides (dynamodb-std.md is the data model)
.kiro/
  specs/ticket-fe, ticket-be Requirements, design, tasks
  agents/, skills/           Custom agent and DynamoDB access pattern skill
  steering/                  These rules
```

## Rules
- Keep the repo root clean. Only README.md lives there besides config files.
- Put frontend code in `js/`, backend code in `infra/lambdas/tickets/`, tests in `tests/` mirroring that split.
- New backend tests go in `tests/backend/`. Property tests go in `tests/backend/properties/` and are named `*.property.test.js`.
- Do not create new docs unless asked, except Kiro spec files.
