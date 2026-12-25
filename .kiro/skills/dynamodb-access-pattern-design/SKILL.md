---
name: dynamodb-access-pattern-design
description: Analyze the DynamoDB single-table design in this repo, design new access patterns with the user using GSI or LSI, and update docs/dynamodb-std.md. Use when a feature needs a new query, filter, sort order or list view on DynamoDB.
---

## Rules

- Never use Scan, on the table or on an index, unless the user explicitly asks for it in this conversation. Every access pattern must resolve to GetItem or Query.
- Change no file until the user approves the design (step 4).
- Ask questions as a numbered list with lettered options. Do not guess.

## Workflow

### 1. Analyze the current design (read-only)

Read these files and summarize entities, keys, indexes, item shape and access patterns:

- `infra/template.yaml`: table, key schema, indexes, IAM actions and index ARNs.
- `infra/lambdas/tickets/repository.mjs`: key mapping and the five operations.
- `infra/lambdas/tickets/service.mjs` and `router.mjs`: which route triggers which pattern.
- `tests/backend/`: fake client, `no-scan.test.js`, template tests.
- `docs/dynamodb-std.md`, if it exists.

Baseline found in the code: one table (`PK`, `SK`), one entity (Ticket), one GSI (`GSI1PK`, `GSI1SK`, projection ALL), no LSI. Only GetItem, PutItem, DeleteItem and Query are allowed by IAM. Updates use a `version` attribute for optimistic locking.

### 2. Gather requirements with the user

For each new access pattern ask: what is read, filters, sort order, page size, expected volume, and whether the read must be strongly consistent.

### 3. Design

Choose in this order and stop at the first option that works:

1. Reuse the base table key.
2. Overload an existing GSI (new key prefix in `GSI1PK` / `GSI1SK`).
3. Add a GSI. Added online, up to 20 per table, eventually consistent only.
4. Add an LSI. Created only at table creation, up to 5, 10 GB limit per partition key value, supports strongly consistent reads. It helps only when one partition key holds several items. Each ticket partition holds one item today, so an LSI would add nothing and would force a new table plus migration.

Also check:

- Avoid a constant partition key on indexes that take heavy traffic. Consider write sharding.
- Project the fewest attributes that serve the query (`KEYS_ONLY` or `INCLUDE` before `ALL`).
- Reject any design that needs Scan, then offer a Query-based alternative.

### 4. Approval gate

Present a table (pattern, operation, index, key condition, sort, projection, consistency) and the trade-offs of the options. Wait for explicit approval.

### 5. Implement after approval

1. `infra/template.yaml`: attribute definitions, index, and IAM `Resource` entry for `.../index/<name>`.
2. `repository.mjs`: write the new key attributes in `toItem`, add Query-based functions, extend the token codec if the sort key changes.
3. `service.mjs` and `router.mjs`: expose the pattern.
4. Tests: repository tests, template tests, and the no-Scan test.
5. Existing items: backfilling new index keys normally needs a one-off Scan. Ask the user for explicit approval first.

### 6. Verify

Run `npm test`. Confirm the code contains no Scan call.

### 7. Update the standard last

Update `docs/dynamodb-std.md` using `references/std-template.md`. Keep it short and scannable: overview, table and keys, indexes, item shape, access-pattern table, rules, change log. Use tables, no long prose, under 500 lines.
