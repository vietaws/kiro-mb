// In-memory fake of a DynamoDB Document Client for the Lambda unit and property tests.
//
// DESIGN DECISION (follow this in tasks 3.x and 4.3):
//   index.mjs is the only Lambda file that imports @aws-sdk/*, and the Lambda package has no
//   node_modules, so tests must never load the SDK. Therefore the repository receives the
//   command constructors by injection:
//
//     createRepository({ client, tableName, commands })
//       commands = { GetCommand, PutCommand, DeleteCommand, QueryCommand }
//
//   - index.mjs passes the real classes from `@aws-sdk/lib-dynamodb`.
//   - Tests pass `commands` from `createFakeDdb()` (tiny classes exported below, each exposing
//     `input`, like the SDK classes).
//   repository.mjs must call `client.send(new commands.GetCommand({...}))` etc. and must not
//   import anything.
//
// The fake matches commands by constructor name (GetCommand, PutCommand, DeleteCommand,
// QueryCommand), so real SDK classes would work too. It throws on ScanCommand and on any
// unknown command (Req 2.3).
//
// Usage:
//   const ddb = createFakeDdb({ pageCap: 3 });
//   const repo = createRepository({ client: ddb.client, tableName: 'T', commands: ddb.commands });
//   ddb.items()          -> array of stored items (copies)
//   ddb.calls            -> array of { name, input } for every send(), in order
//   ddb.pageCap = n      -> max items per Query response (simulates the 1 MB limit); null = none
//   ddb.hooks.beforeSend -> optional async (name, input) => void, to simulate concurrent writes

export class GetCommand {
  constructor(input) {
    this.input = input;
  }
}
export class PutCommand {
  constructor(input) {
    this.input = input;
  }
}
export class DeleteCommand {
  constructor(input) {
    this.input = input;
  }
}
export class QueryCommand {
  constructor(input) {
    this.input = input;
  }
}
export class ScanCommand {
  constructor(input) {
    this.input = input;
  }
}

export class ConditionalCheckFailedException extends Error {
  constructor(message = 'The conditional request failed') {
    super(message);
    this.name = 'ConditionalCheckFailedException';
    this.$metadata = { httpStatusCode: 400 };
  }
}

const clone = (value) => structuredClone(value);
const keyOf = (pk, sk) => `${pk}\u0000${sk}`;

function resolveNames(expression, names = {}) {
  return expression.replace(/#\w+/g, (token) => {
    if (!(token in names)) throw new Error(`Fake DDB: unresolved attribute name ${token}`);
    return names[token];
  });
}

function normalize(expression, names) {
  return resolveNames(expression, names).replace(/\s+/g, ' ').trim();
}

// Supports exactly the conditions the repository uses.
function checkCondition(input, existing) {
  if (!input.ConditionExpression) return;
  const expr = normalize(input.ConditionExpression, input.ExpressionAttributeNames);
  const values = input.ExpressionAttributeValues ?? {};
  let ok;
  if (expr === 'attribute_not_exists(PK)') {
    ok = existing === undefined;
  } else if (expr === 'attribute_exists(PK)') {
    ok = existing !== undefined;
  } else if (expr === 'attribute_exists(PK) AND version = :prev') {
    if (!(':prev' in values)) throw new Error('Fake DDB: missing :prev value');
    ok = existing !== undefined && existing.version === values[':prev'];
  } else {
    throw new Error(`Fake DDB: unsupported ConditionExpression "${expr}"`);
  }
  if (!ok) throw new ConditionalCheckFailedException();
}

function requireKey(key, what) {
  if (!key || typeof key.PK !== 'string' || typeof key.SK !== 'string') {
    throw new Error(`Fake DDB: ${what} needs a string PK and SK`);
  }
}

// Total order of the GSI1 entries: GSI1SK, then table key as tie-breaker.
function compareIndexEntries(a, b) {
  if (a.GSI1SK !== b.GSI1SK) return a.GSI1SK < b.GSI1SK ? -1 : 1;
  if (a.PK !== b.PK) return a.PK < b.PK ? -1 : 1;
  return 0;
}

export function createFakeDdb({ pageCap = null, items = [] } = {}) {
  const table = new Map();
  const calls = [];
  const hooks = { beforeSend: null };

  for (const item of items) {
    requireKey(item, 'seed item');
    table.set(keyOf(item.PK, item.SK), clone(item));
  }

  const state = {
    pageCap,
    calls,
    hooks,
    commands: { GetCommand, PutCommand, DeleteCommand, QueryCommand },
    items: () => [...table.values()].map(clone),
    client: null,
  };

  function get(input) {
    requireKey(input.Key, 'GetCommand Key');
    const found = table.get(keyOf(input.Key.PK, input.Key.SK));
    return found === undefined ? {} : { Item: clone(found) };
  }

  function put(input) {
    requireKey(input.Item, 'PutCommand Item');
    const k = keyOf(input.Item.PK, input.Item.SK);
    checkCondition(input, table.get(k));
    table.set(k, clone(input.Item));
    return {};
  }

  function del(input) {
    requireKey(input.Key, 'DeleteCommand Key');
    const k = keyOf(input.Key.PK, input.Key.SK);
    checkCondition(input, table.get(k));
    table.delete(k);
    return {};
  }

  function query(input) {
    if (input.IndexName !== 'GSI1') {
      throw new Error(`Fake DDB: only IndexName "GSI1" is supported, got ${input.IndexName}`);
    }
    const condition = normalize(input.KeyConditionExpression ?? '', input.ExpressionAttributeNames);
    const match = /^GSI1PK = (:\w+)$/.exec(condition);
    if (!match) throw new Error(`Fake DDB: unsupported KeyConditionExpression "${condition}"`);
    const partition = (input.ExpressionAttributeValues ?? {})[match[1]];

    let entries = [...table.values()].filter(
      (item) => item.GSI1PK === partition && typeof item.GSI1SK === 'string',
    );
    entries.sort(compareIndexEntries);
    if (input.ScanIndexForward === false) entries.reverse();

    const start = input.ExclusiveStartKey;
    if (start) {
      if (start.GSI1PK !== partition || typeof start.GSI1SK !== 'string' || typeof start.PK !== 'string') {
        throw new Error('Fake DDB: invalid ExclusiveStartKey');
      }
      // Position only: the start item does not have to exist (deleted cursor still works).
      const sign = input.ScanIndexForward === false ? -1 : 1;
      entries = entries.filter((item) => sign * compareIndexEntries(item, start) > 0);
    }

    const limits = [input.Limit, state.pageCap].filter((n) => Number.isInteger(n) && n > 0);
    const effective = limits.length ? Math.min(...limits) : Infinity;
    const page = entries.slice(0, effective);
    const result = { Items: page.map(clone), Count: page.length, ScannedCount: page.length };
    // Like DynamoDB, a response that stops at its limit carries LastEvaluatedKey even when
    // nothing is left, so callers must tolerate a following empty page.
    if (page.length > 0 && page.length === effective) {
      const last = page[page.length - 1];
      result.LastEvaluatedKey = { GSI1PK: last.GSI1PK, GSI1SK: last.GSI1SK, PK: last.PK, SK: last.SK };
    }
    return result;
  }

  state.client = {
    async send(command) {
      const name = command?.constructor?.name;
      const input = command?.input ?? {};
      calls.push({ name, input: clone(input) });
      if (hooks.beforeSend) await hooks.beforeSend(name, input);
      switch (name) {
        case 'GetCommand':
          return get(input);
        case 'PutCommand':
          return put(input);
        case 'DeleteCommand':
          return del(input);
        case 'QueryCommand':
          return query(input);
        case 'ScanCommand':
          throw new Error('Fake DDB: ScanCommand is not allowed (Req 2.3)');
        default:
          throw new Error(`Fake DDB: unsupported command ${name}`);
      }
    },
  };

  return state;
}
