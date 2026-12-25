import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

// Requirement 2.3: the Ticket_Function uses only GetItem, PutItem, DeleteItem and Query.
// Match the DynamoDB Scan operation (`Scan`, `ScanCommand`) but not `ScanIndexForward`.
const SCAN_RE = /\bScan(Command)?\b/;
const EXTENSIONS = new Set(['.mjs', '.js', '.json']);
const LAMBDAS_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'infra', 'lambdas');

function listFiles(dir) {
  const files = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) files.push(...listFiles(full));
    else if (EXTENSIONS.has(extname(entry.name))) files.push(full);
  }
  return files;
}

describe('no DynamoDB Scan in Lambda code (Req 2.3)', () => {
  it('matcher flags Scan operations and ignores ScanIndexForward', () => {
    assert.ok(SCAN_RE.test('new ScanCommand({ TableName })'));
    assert.ok(SCAN_RE.test('client.Scan({})'));
    assert.ok(SCAN_RE.test('Scan('));
    assert.ok(SCAN_RE.test('import { ScanCommand } from "@aws-sdk/lib-dynamodb"'));
    assert.equal(SCAN_RE.test('ScanIndexForward: false'), false);
    assert.equal(SCAN_RE.test('const ScanIndexForward = false;'), false);
  });

  it('finds Lambda source files to check', () => {
    assert.ok(listFiles(LAMBDAS_DIR).length > 0);
  });

  it('no .mjs/.js/.json file under infra/lambdas references Scan', () => {
    const offenders = [];
    for (const file of listFiles(LAMBDAS_DIR)) {
      const lines = readFileSync(file, 'utf8').split('\n');
      lines.forEach((line, i) => {
        if (SCAN_RE.test(line)) offenders.push(`${file}:${i + 1}: ${line.trim()}`);
      });
    }
    assert.deepEqual(offenders, []);
  });
});
