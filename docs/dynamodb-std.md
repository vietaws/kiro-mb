# DynamoDB Standard

Single-table design for the ticket backend. Source of truth in code: `infra/template.yaml` (table, IAM) and `infra/lambdas/tickets/repository.mjs` (key mapping, operations).

## 1. Overview

| Item | Value |
|---|---|
| Table | `TicketTable` (name injected as `TABLE_NAME`) |
| Entities | Ticket (one entity) |
| Billing | `PAY_PER_REQUEST` |
| Protection | PITR on, SSE on, `DeletionPolicy` and `UpdateReplacePolicy` = `Retain` |
| Read consistency | Eventually consistent only (`ConsistentRead` is never set) |
| Allowed operations | `GetItem`, `PutItem`, `DeleteItem`, `Query` |
| Scan | Not allowed (no IAM permission, enforced by `tests/backend/no-scan.test.js`) |

## 2. Table and keys

| Attribute | Type | Role | Value |
|---|---|---|---|
| `PK` | S | Partition key | `TICKET#<id>` |
| `SK` | S | Sort key | `TICKET` (constant) |

- `<id>` is `TCK-` + 26-character ULID (`TCK-[0-9A-HJKMNP-TV-Z]{26}`).
- Each partition holds exactly one item.

## 3. Indexes

| Index | Type | Partition key | Sort key | Projection | Purpose |
|---|---|---|---|---|---|
| `GSI1` | GSI | `GSI1PK` = `TICKETS` | `GSI1SK` = `<createdDate>#<id>` | `ALL` | List tickets, newest first |

- No LSI. An LSI would add nothing because each `PK` has one item, and it can only be created with the table.
- `GSI1PK` is a constant, so every ticket lands in one index partition. This is acceptable at current volume. Consider write sharding if write traffic grows.
- `createdDate` is an ISO-8601 UTC string with milliseconds (`YYYY-MM-DDTHH:mm:ss.SSSZ`), so lexical order equals time order.
- IAM grants `Query` on the table ARN and on `.../index/GSI1`.

## 4. Item shape

| Attribute | Type | API-visible | Notes |
|---|---|---|---|
| `PK`, `SK` | S | No | Table keys |
| `GSI1PK`, `GSI1SK` | S | No | Index keys, written on every put |
| `entityType` | S | No | `Ticket` |
| `version` | N | No | Starts at 1, +1 on each update (optimistic lock) |
| `id` | S | Yes | `TCK-<ULID>` |
| `title`, `description` | S | Yes | |
| `category` | S | Yes | One of the values in `constants.mjs` |
| `sla` | S | Yes | `Critical`, `High`, `Medium`, `Low` (default `Low`) |
| `status` | S | Yes | `Open`, `In Progress`, `Resolved`, `Closed` (default `Open`) |
| `creator` | S | Yes | Immutable after create |
| `resolver` | S or NULL | Yes | Blank values stored as null |
| `createdDate`, `lastUpdatedDate` | S | Yes | ISO-8601 UTC |
| `resolvedDate` | S or NULL | Yes | Set when status becomes `Resolved` |

Attributes marked "No" are stripped by `toTicket` before the response.

## 5. Access patterns

| # | Pattern | Route | Operation | Index | Key condition | Sort | Condition / notes |
|---|---|---|---|---|---|---|---|
| 1 | Get ticket by id | `GET /tickets/{id}` | `GetItem` | Table | `PK = TICKET#<id>`, `SK = TICKET` | n/a | Missing item returns 404 |
| 2 | Create ticket | `POST /tickets` | `PutItem` | Table | `PK`, `SK` | n/a | `attribute_not_exists(PK)`, else 409 |
| 3 | Update ticket | `PUT /tickets/{id}` | `GetItem` then `PutItem` | Table | `PK`, `SK` | n/a | `attribute_exists(PK) AND version = :prev`, else 404 or 409 |
| 4 | Delete ticket | `DELETE /tickets/{id}` | `DeleteItem` | Table | `PK`, `SK` | n/a | `attribute_exists(PK)`, else 404 |
| 5 | List tickets | `GET /tickets` | `Query` | `GSI1` | `GSI1PK = TICKETS` | `GSI1SK` descending | Paged, see below |

### List paging

| Parameter | Rule |
|---|---|
| `limit` | Integer 1 to 100, default 20. Checked before `nextToken` |
| `nextToken` | `base64url(JSON {v: 1, k: GSI1SK})`. Decoded to an `ExclusiveStartKey` of `GSI1PK`, `GSI1SK`, `PK`, `SK` |
| Page detection | Query collects `limit + 1` items, loops while `LastEvaluatedKey` exists. The extra item only signals another page |
| Bad token | HTTP 400 on field `nextToken`, before any DynamoDB call |

## 6. Rules

| Rule | Detail |
|---|---|
| No Scan | Never on the table or an index. Every pattern resolves to `GetItem` or `Query` |
| Least privilege | IAM lists only the four actions, only on the table and `GSI1` |
| Optimistic locking | Every update writes `version + 1` guarded by `version = :prev` |
| Validate first | Input and token checks run before any DynamoDB call |
| Hidden storage keys | Key, `entityType` and `version` attributes never reach the API |
| New index | Add the `AttributeDefinitions` entry, the index, and its `.../index/<name>` IAM resource together |
| Index design order | Reuse base key, then overload `GSI1`, then add a GSI. An LSI only fits when one `PK` holds several items, and it needs a new table |
| Projection | Use the smallest projection that serves the query (`KEYS_ONLY` or `INCLUDE` before `ALL`) |
| Backfill | Filling new index keys on existing items normally needs a one-off Scan. Get explicit approval first |

## 7. Tests

| File | Covers |
|---|---|
| `tests/backend/repository.test.js` | Key mapping, operations, conditions |
| `tests/backend/no-scan.test.js` | No `Scan` or `ScanCommand` under `infra/lambdas` |
| `tests/backend/template.test.js` | Table, index and IAM in the template |
| `tests/backend/properties/next-token.property.test.js` | Token codec |
| `tests/backend/properties/page-walk.property.test.js` | Paging across the list query |

Run with `npm test`.

## 8. Change log

| Date | Change |
|---|---|
| 2026-12-23 | Initial standard written from the current code: one table, one GSI, five access patterns |
