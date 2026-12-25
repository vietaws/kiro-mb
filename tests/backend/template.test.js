import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

// Text-based checks on infra/template.yaml (no YAML dependency).
// Requirements: 1.1, 1.2, 1.5, 2.4, 3.1, 10.1 (plus the template facts the design lists for 1.3, 1.4, 2.5, 3.3, 3.5).
const TEMPLATE_PATH = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'infra', 'template.yaml');

/** Raw template text; throws a clear error while infra/template.yaml does not exist yet. */
function readTemplate() {
  if (!existsSync(TEMPLATE_PATH)) {
    throw new Error(`infra/template.yaml not found at ${TEMPLATE_PATH}`);
  }
  return readFileSync(TEMPLATE_PATH, 'utf8');
}

/** Template text without full-line and trailing ` # ...` comments, so negative checks ignore prose. */
function stripComments(text) {
  return text
    .split('\n')
    .filter((line) => !/^\s*#/.test(line))
    .map((line) => line.replace(/\s+#.*$/, ''))
    .join('\n');
}

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Regex for `key: value` on one line; value may be single-, double- or un-quoted. */
function keyValueRe(key, value) {
  return new RegExp(`^[ \\t]*(?:-[ \\t]+)?${escapeRe(key)}:[ \\t]*(['"]?)${escapeRe(value)}\\1[ \\t]*$`, 'm');
}

/** Lines nested under the `name:` key (any indentation), or null when the key is absent. */
function block(text, name) {
  const lines = text.split('\n');
  const start = lines.findIndex((l) => new RegExp(`^[ \\t]*${escapeRe(name)}:[ \\t]*$`).test(l));
  if (start === -1) return null;
  const indent = lines[start].match(/^[ \t]*/)[0].length;
  const out = [];
  for (let i = start + 1; i < lines.length; i++) {
    const line = lines[i];
    if (line.trim() !== '' && line.match(/^[ \t]*/)[0].length <= indent) break;
    out.push(line);
  }
  return out.join('\n');
}

/** True when an IAM `Action` is a bare wildcard in scalar, list-item or flow-list form. */
const BARE_WILDCARD_ACTION_RE = /Action:[ \t]*(?:\[[^\]]*['"]?\*['"]?[^\]]*\]|['"]?\*['"]?[ \t]*$)|Action:[ \t]*\n(?:[ \t]*-[ \t]+[^\n]*\n)*?[ \t]*-[ \t]+['"]?\*['"]?[ \t]*$/m;

describe('infra/template.yaml (text checks)', () => {
  it('matcher helpers behave as intended', () => {
    assert.ok(keyValueRe('PayloadFormatVersion', '2.0').test("PayloadFormatVersion: '2.0'"));
    assert.ok(keyValueRe('PayloadFormatVersion', '2.0').test('    PayloadFormatVersion: "2.0"  '));
    assert.equal(keyValueRe('PayloadFormatVersion', '2.0').test("PayloadFormatVersion: '2.01'"), false);
    assert.ok(keyValueRe('RouteKey', 'GET /tickets').test("RouteKey: 'GET /tickets'"));
    assert.equal(keyValueRe('RouteKey', 'GET /tickets').test("RouteKey: 'GET /tickets/{id}'"), false);
    assert.ok(BARE_WILDCARD_ACTION_RE.test("Action: '*'"));
    assert.ok(BARE_WILDCARD_ACTION_RE.test('Action: "*"'));
    assert.ok(BARE_WILDCARD_ACTION_RE.test('Action:\n  - dynamodb:GetItem\n  - "*"\n'));
    assert.ok(BARE_WILDCARD_ACTION_RE.test("Action: ['*']"));
    assert.equal(BARE_WILDCARD_ACTION_RE.test('Action:\n  - dynamodb:GetItem\n  - dynamodb:Query\n'), false);
    assert.equal(BARE_WILDCARD_ACTION_RE.test("Resource: '*'"), false);
  });

  it('exists', () => {
    assert.ok(existsSync(TEMPLATE_PATH), 'infra/template.yaml must exist');
  });

  describe('plain CloudFormation (Req 1.1)', () => {
    it('has no SAM transform and no AWS::Serverless resource', () => {
      const text = stripComments(readTemplate());
      assert.equal(/^Transform:/m.test(text), false, 'Transform must not be used');
      assert.equal(/AWS::Serverless/.test(text), false, 'AWS::Serverless types must not be used');
    });
  });

  describe('parameters (Req 1.3)', () => {
    it('declares StageName, AllowedOrigins, ThrottleRateLimit, ThrottleBurstLimit and LogRetentionDays', () => {
      const params = block(stripComments(readTemplate()), 'Parameters');
      assert.ok(params, 'Parameters section is missing');
      for (const name of ['StageName', 'AllowedOrigins', 'ThrottleRateLimit', 'ThrottleBurstLimit', 'LogRetentionDays']) {
        assert.match(params, new RegExp(`^[ \\t]+${name}:[ \\t]*$`, 'm'), `parameter ${name} is missing`);
      }
    });
  });

  describe('outputs (Req 1.4)', () => {
    it('declares ApiUrl and TableName', () => {
      const outputs = block(stripComments(readTemplate()), 'Outputs');
      assert.ok(outputs, 'Outputs section is missing');
      for (const name of ['ApiUrl', 'TableName']) {
        assert.match(outputs, new RegExp(`^[ \\t]+${name}:[ \\t]*$`, 'm'), `output ${name} is missing`);
      }
    });
  });

  describe('routes and integration (Req 3.1)', () => {
    const ROUTE_KEYS = ['GET /tickets', 'POST /tickets', 'GET /tickets/{id}', 'PUT /tickets/{id}', 'DELETE /tickets/{id}'];

    for (const routeKey of ROUTE_KEYS) {
      it(`defines RouteKey '${routeKey}'`, () => {
        assert.match(stripComments(readTemplate()), keyValueRe('RouteKey', routeKey));
      });
    }

    it('defines exactly five routes and no OPTIONS route (API Gateway answers preflight)', () => {
      const text = stripComments(readTemplate());
      const keys = [...text.matchAll(/^[ \t]*RouteKey:[ \t]*(.+?)[ \t]*$/gm)].map((m) => m[1].replace(/^['"]|['"]$/g, ''));
      assert.deepEqual([...keys].sort(), [...ROUTE_KEYS].sort());
      assert.equal(/\bOPTIONS\b/.test(text), false, 'no OPTIONS route or method may appear');
    });

    it("uses IntegrationType AWS_PROXY with PayloadFormatVersion '2.0'", () => {
      const text = stripComments(readTemplate());
      assert.match(text, keyValueRe('IntegrationType', 'AWS_PROXY'));
      assert.match(text, keyValueRe('PayloadFormatVersion', '2.0'));
    });

    it('sets TimeoutInMillis: 10000 on the integration', () => {
      assert.match(stripComments(readTemplate()), keyValueRe('TimeoutInMillis', '10000'));
    });
  });

  describe('CORS (Req 10.1)', () => {
    it('sets AllowOrigins: !Ref AllowedOrigins', () => {
      assert.match(stripComments(readTemplate()), keyValueRe('AllowOrigins', '!Ref AllowedOrigins'));
    });
  });

  describe('Lambda function (Req 1.2, 3.3, 3.5)', () => {
    it('references the code by the relative path lambdas/tickets/', () => {
      assert.match(stripComments(readTemplate()), keyValueRe('Code', 'lambdas/tickets/'));
    });

    it('runs on nodejs24.x', () => {
      assert.match(stripComments(readTemplate()), keyValueRe('Runtime', 'nodejs24.x'));
    });

    it('runs on arm64', () => {
      assert.match(
        stripComments(readTemplate()),
        /Architectures:[ \t]*(?:\[[ \t]*['"]?arm64['"]?[ \t]*\]|\n[ \t]*-[ \t]+['"]?arm64['"]?[ \t]*$)/m,
      );
    });

    it('sets Timeout: 8', () => {
      assert.match(stripComments(readTemplate()), keyValueRe('Timeout', '8'));
    });
  });

  describe('Ticket_Table (Req 1.5, 2.5)', () => {
    it('defines TicketTable', () => {
      assert.ok(block(stripComments(readTemplate()), 'TicketTable'), 'TicketTable resource is missing');
    });

    it('retains the table on stack deletion and on replacement', () => {
      const table = block(stripComments(readTemplate()), 'TicketTable');
      assert.ok(table, 'TicketTable resource is missing');
      // DeletionPolicy / UpdateReplacePolicy are resource-level attributes: they sit beside Type, so
      // they belong to the resource block (the table block ends at the next resource key).
      assert.match(table, keyValueRe('DeletionPolicy', 'Retain'));
      assert.match(table, keyValueRe('UpdateReplacePolicy', 'Retain'));
    });

    it('uses on-demand billing (PAY_PER_REQUEST)', () => {
      const table = block(stripComments(readTemplate()), 'TicketTable');
      assert.ok(table, 'TicketTable resource is missing');
      assert.match(table, keyValueRe('BillingMode', 'PAY_PER_REQUEST'));
    });

    it('enables point-in-time recovery', () => {
      const table = block(stripComments(readTemplate()), 'TicketTable');
      assert.ok(table, 'TicketTable resource is missing');
      assert.match(table, /^[ \t]*PointInTimeRecoveryEnabled:[ \t]*(['"]?)true\1[ \t]*$/im);
    });
  });

  describe('least-privilege IAM (Req 2.4)', () => {
    it('grants GetItem, PutItem, DeleteItem and Query', () => {
      const text = stripComments(readTemplate());
      for (const action of ['GetItem', 'PutItem', 'DeleteItem', 'Query']) {
        assert.match(text, new RegExp(`['"]?dynamodb:${action}['"]?[ \\t]*(?:$|,|\\])`, 'm'), `dynamodb:${action} is missing`);
      }
    });

    it('does not grant dynamodb:Scan', () => {
      assert.equal(/dynamodb:Scan/i.test(stripComments(readTemplate())), false);
    });

    it('does not grant dynamodb:* or a bare * action', () => {
      const text = stripComments(readTemplate());
      assert.equal(/dynamodb:\*/i.test(text), false, 'dynamodb:* must not be granted');
      assert.equal(BARE_WILDCARD_ACTION_RE.test(text), false, 'Action "*" must not be granted');
    });
  });
});
