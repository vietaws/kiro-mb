# Helpdesk Tickets

Banking helpdesk ticket SPA (vanilla HTML, CSS and JavaScript) backed by a serverless REST API on AWS.

This is repo for internal use only.

```
Browser SPA (js/api.js, fetch)
  -> API Gateway HTTP API (v2), CORS, throttling
  -> one Lambda function (nodejs24.x, arm64)
  -> one DynamoDB table (single-table design, GSI1, never scanned)
```

Everything backend-related is defined in `infra/template.yaml` (plain CloudFormation, no SAM) and deployed to **ap-southeast-1 (Singapore)**.

> **Security note.** The API has **no authentication** in this release. Anyone who has the invoke URL can read, change and delete tickets. Stage throttling is the only guard. **Do not load real customer data** until authentication is added.

## Prerequisites

- AWS CLI v2, configured with credentials for the target account (`aws sts get-caller-identity` should succeed).
- Node.js 22 or newer (24 matches the Lambda runtime) and npm, to run the tests.
- Python 3 (for `python3 -m http.server`) or Node.js (for `npx serve`), to serve the SPA locally.
- Permissions for the deploying principal. It needs to create and update:
  - CloudFormation stacks, and read and write the S3 artifact bucket.
  - IAM roles (the stack creates one unnamed role, hence `CAPABILITY_IAM`), Lambda functions and permissions, API Gateway v2 APIs, routes and stages, DynamoDB tables, and CloudWatch Logs log groups.
  - API Gateway access logging for HTTP APIs: `logs:CreateLogDelivery`, `logs:PutResourcePolicy` and the related log-delivery actions listed in the [API Gateway developer guide](https://docs.aws.amazon.com/apigateway/latest/developerguide/http-api-logging.html). See the comment above `ApiStage` in `infra/template.yaml`.

All commands below target ap-southeast-1. Run them from the repository root.

## 1. Run the tests

```bash
npm install
npm test
```

The tests run offline (a fake DynamoDB client and a stubbed `fetch`); they do not touch AWS.

## 2. Create the S3 artifact bucket (one time)

`aws cloudformation package` uploads the zipped Lambda code to this bucket. Bucket names are global, so pick a unique one.

```bash
export ARTIFACT_BUCKET=ticket-mb-artifacts-274595021951
aws s3 mb "s3://$ARTIFACT_BUCKET" --region ap-southeast-1
```

## 3. Package the template

`infra/template.yaml` points at `lambdas/tickets/`. `package` zips that folder, uploads it and writes a new template that references the S3 object. Write the output outside the repository.

```bash
aws cloudformation package \
  --template-file infra/template.yaml \
  --s3-bucket "$ARTIFACT_BUCKET" \
  --output-template-file /tmp/ticket-be.packaged.yaml \
  --region ap-southeast-1
```

## 4. Deploy the stack

```bash
aws cloudformation deploy \
  --template-file /tmp/ticket-be.packaged.yaml \
  --stack-name ticket-be \
  --capabilities CAPABILITY_IAM \
  --region ap-southeast-1
```

Optional `--parameter-overrides` (defaults in parentheses):

| Parameter | Default | Meaning |
|---|---|---|
| `StageName` | `dev` | Stage name; first path segment of the invoke URL |
| `AllowedOrigins` | `http://localhost:8080,https://ticket.viet.vn` | Exact CORS origins, comma-separated, no wildcard |
| `ThrottleRateLimit` | `10` | Steady-state requests per second |
| `ThrottleBurstLimit` | `20` | Burst capacity in requests |
| `LogRetentionDays` | `14` | Retention of the function and access log groups |

Example:

```bash
aws cloudformation deploy \
  --template-file /tmp/ticket-be.packaged.yaml \
  --stack-name ticket-be \
  --capabilities CAPABILITY_IAM \
  --region ap-southeast-1 \
  --parameter-overrides StageName=dev ThrottleRateLimit=10 ThrottleBurstLimit=20
```

## 5. Read the stack outputs

```bash
aws cloudformation describe-stacks \
  --stack-name ticket-be \
  --region ap-southeast-1 \
  --query "Stacks[0].Outputs"
```

| Output | Use |
|---|---|
| `ApiUrl` | Invoke URL, no trailing slash. Goes into `js/config.js`. |
| `TableName` | DynamoDB table name. Needed for manual deletion (see Teardown). |

## 6. Point the SPA at the API

Edit `js/config.js` and set `API_BASE_URL` to the `ApiUrl` value. Keep it free of a trailing slash.

```js
export const API_BASE_URL = 'https://<api-id>.execute-api.ap-southeast-1.amazonaws.com/dev';
```

## 7. Serve the SPA on port 8080

ES modules do not load from `file://`, so use a static server. Port 8080 matches the default `AllowedOrigins`; the origin is `http://localhost:8080`, not `127.0.0.1`.

```bash
python3 -m http.server 8080
```

or

```bash
npx serve -l 8080
```

Open <http://localhost:8080>. The table starts empty; there is no seed data.

## 8. Allow another origin

CORS origins are a stack parameter, so adding one is a stack update with no code change. Origins must be exact (scheme, host and port, no path or trailing slash). Re-package only if the Lambda code changed.

When you pass `--parameter-overrides`, restate every parameter you customized earlier (and keep the existing origins in the list), so none of them falls back to its default.

```bash
aws cloudformation deploy \
  --template-file /tmp/ticket-be.packaged.yaml \
  --stack-name ticket-be \
  --capabilities CAPABILITY_IAM \
  --region ap-southeast-1 \
  --parameter-overrides "AllowedOrigins=http://localhost:8080,https://ticket.viet.vn,https://<new-origin>"
```

If `/tmp/ticket-be.packaged.yaml` no longer exists, repeat step 3 first.

## 9. Smoke checklist

Set up shell variables once:

```bash
export API=$(aws cloudformation describe-stacks --stack-name ticket-be --region ap-southeast-1 \
  --query "Stacks[0].Outputs[?OutputKey=='ApiUrl'].OutputValue" --output text)
echo "$API"
```

User ids for `creator` and `resolver` are `u1` to `u5`. Categories, statuses and SLA values are in `js/constants.js`.

**Eventual consistency.** Reads use DynamoDB default consistency, and the list reads from a global secondary index. A ticket created a moment ago may take a short time to appear in `GET /tickets`, and an update issued right after a write can return 409. Wait a second and retry or reload.

### 9.1 CRUD with curl

Create (expect 201 and a `TCK-...` id):

```bash
curl -sS -i -X POST "$API/tickets" \
  -H 'content-type: application/json' \
  -d '{"title":"Card declined abroad","description":"Customer card was declined at an overseas merchant.","category":"Cards","creator":"u1"}'
```

Capture the id from the response, or paste it by hand:

```bash
export ID=<TCK-id-from-the-response>
```

List (expect 200 with `items` and `nextToken`; the new ticket can lag briefly):

```bash
curl -sS -i "$API/tickets?limit=20"
```

Get (expect 200):

```bash
curl -sS -i "$API/tickets/$ID"
```

Update (expect 200; `lastUpdatedDate` changes):

```bash
curl -sS -i -X PUT "$API/tickets/$ID" \
  -H 'content-type: application/json' \
  -d '{"status":"Resolved","resolver":"u2"}'
```

Delete (expect 204, then 404 on a second get):

```bash
curl -sS -i -X DELETE "$API/tickets/$ID"
curl -sS -i "$API/tickets/$ID"
```

Validation (expect 400 with `errors[]`):

```bash
curl -sS -i -X POST "$API/tickets" \
  -H 'content-type: application/json' \
  -d '{"title":"","description":"x","category":"Cards","creator":"u1"}'
```

### 9.2 CORS preflight

From each Allowed_Origin the response must include `access-control-allow-origin` equal to that origin:

```bash
for ORIGIN in http://localhost:8080 https://ticket.viet.vn; do
  echo "--- $ORIGIN"
  curl -sS -i -X OPTIONS "$API/tickets" \
    -H "Origin: $ORIGIN" \
    -H 'Access-Control-Request-Method: POST' \
    -H 'Access-Control-Request-Headers: content-type'
done
```

From any other origin the response must contain **no** `access-control-allow-origin` header:

```bash
curl -sS -i -X OPTIONS "$API/tickets" \
  -H 'Origin: https://evil.example' \
  -H 'Access-Control-Request-Method: POST' \
  -H 'Access-Control-Request-Headers: content-type'
```

### 9.3 Throttling

Send a burst well above the default limits (rate 10/s, burst 20). Some responses should be `429`:

```bash
seq 1 100 | xargs -P 50 -I{} curl -s -o /dev/null -w '%{http_code}\n' "$API/tickets?limit=1" | sort | uniq -c
```

Wait a few seconds before continuing so the bucket refills.

### 9.4 UI from http://localhost:8080

With the SPA served as in step 7, check in the browser:

1. Create a ticket; it appears in the list (reload if it is slow to show).
2. Open the ticket, edit it (for example set status Resolved with a resolver), and confirm the change.
3. Delete the ticket and confirm it disappears.
4. Create 21 or more tickets and page with Next and Previous.
5. Reload the page; the remaining tickets are still there.

### 9.5 No Scan in CloudWatch

The function role has no `dynamodb:Scan`, so a Scan would fail. To confirm none ran, open CloudWatch > Metrics > DynamoDB > Table Metrics for the `TableName` output, region ap-southeast-1, and check that there is no `SuccessfulRequestLatency` datapoint with `Operation = Scan`. Only `GetItem`, `PutItem`, `DeleteItem` and `Query` should appear.

## Teardown

Delete the stack:

```bash
aws cloudformation delete-stack --stack-name ticket-be --region ap-southeast-1
aws cloudformation wait stack-delete-complete --stack-name ticket-be --region ap-southeast-1
```

This removes the API, function, role and log groups. **The DynamoDB table is retained** (`DeletionPolicy: Retain`), so its tickets survive. To delete it too, read the name from the `TableName` output before deleting the stack, then:

```bash
aws dynamodb delete-table --table-name <TableName-output> --region ap-southeast-1
```

This permanently deletes all tickets. To remove the artifact bucket as well:

```bash
aws s3 rb "s3://$ARTIFACT_BUCKET" --force --region ap-southeast-1
```
