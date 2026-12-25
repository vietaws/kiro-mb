// DynamoDB access for tickets: key mapping, five operations and the Next_Token codec.
//
// The client and the command classes are injected, so this module imports no SDK and tests run
// offline. Only GetItem, PutItem, DeleteItem and Query are used. Reads use DynamoDB's default
// (eventually consistent) mode, so no ConsistentRead option is ever set.
import { HttpError } from './errors.mjs';

const GSI_NAME = 'GSI1';
const LIST_PARTITION = 'TICKETS';
const SORT_KEY = 'TICKET';
const ENTITY_TYPE = 'Ticket';
const TOKEN_VERSION = 1;

// Attributes that exist only in storage and never reach the API (Req 2.6).
const STORAGE_ATTRIBUTES = ['PK', 'SK', 'GSI1PK', 'GSI1SK', 'entityType', 'version'];

const ISO_PATTERN = '\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}\\.\\d{3}Z';
const ID_PATTERN = 'TCK-[0-9A-HJKMNP-TV-Z]{26}';
const TOKEN_KEY_PATTERN = new RegExp(`^${ISO_PATTERN}#${ID_PATTERN}$`);
const TOKEN_CHARS = /^[A-Za-z0-9_-]+$/;

const partitionKey = (id) => `TICKET#${id}`;
const indexSortKey = (ticket) => `${ticket.createdDate}#${ticket.id}`;

function invalidToken() {
  return new HttpError(400, 'Invalid nextToken', [
    { field: 'nextToken', message: 'nextToken is not valid.' },
  ]);
}

// Next_Token = base64url(JSON {v: 1, k: GSI1SK}).
export function encodeToken(gsi1sk) {
  return Buffer.from(JSON.stringify({ v: TOKEN_VERSION, k: gsi1sk }), 'utf8').toString('base64url');
}

// Returns the ExclusiveStartKey for a token, or throws HttpError 400 on field `nextToken`.
export function decodeToken(token) {
  if (typeof token !== 'string' || !TOKEN_CHARS.test(token)) throw invalidToken();
  const bytes = Buffer.from(token, 'base64url');
  // Reject non-canonical encodings (e.g. stray trailing characters that decode leniently).
  if (bytes.toString('base64url') !== token) throw invalidToken();

  let payload;
  try {
    payload = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } catch {
    throw invalidToken();
  }
  if (payload === null || typeof payload !== 'object' || Array.isArray(payload)) throw invalidToken();
  const keys = Object.keys(payload);
  if (keys.length !== 2 || !keys.includes('v') || !keys.includes('k')) throw invalidToken();
  if (payload.v !== TOKEN_VERSION) throw invalidToken();
  const { k } = payload;
  if (typeof k !== 'string' || !TOKEN_KEY_PATTERN.test(k)) throw invalidToken();

  const id = k.slice(k.lastIndexOf('#') + 1);
  return { GSI1PK: LIST_PARTITION, GSI1SK: k, PK: partitionKey(id), SK: SORT_KEY };
}

function toItem(ticket, version) {
  return {
    ...ticket,
    PK: partitionKey(ticket.id),
    SK: SORT_KEY,
    GSI1PK: LIST_PARTITION,
    GSI1SK: indexSortKey(ticket),
    entityType: ENTITY_TYPE,
    version,
  };
}

function toTicket(item) {
  const ticket = { ...item };
  for (const attr of STORAGE_ATTRIBUTES) delete ticket[attr];
  return ticket;
}

const isConditionFailure = (err) => err?.name === 'ConditionalCheckFailedException';

export function createRepository({ client, tableName, commands }) {
  const { GetCommand, PutCommand, DeleteCommand, QueryCommand } = commands;

  async function get(id) {
    const result = await client.send(
      new GetCommand({ TableName: tableName, Key: { PK: partitionKey(id), SK: SORT_KEY } }),
    );
    if (!result.Item) return null;
    return { ticket: toTicket(result.Item), version: result.Item.version };
  }

  async function put(ticket) {
    try {
      await client.send(
        new PutCommand({
          TableName: tableName,
          Item: toItem(ticket, 1),
          ConditionExpression: 'attribute_not_exists(PK)',
        }),
      );
    } catch (err) {
      if (isConditionFailure(err)) throw new HttpError(409, 'Ticket already exists');
      throw err;
    }
  }

  async function replace(ticket, expectedVersion) {
    try {
      await client.send(
        new PutCommand({
          TableName: tableName,
          Item: toItem(ticket, expectedVersion + 1),
          ConditionExpression: 'attribute_exists(PK) AND version = :prev',
          ExpressionAttributeValues: { ':prev': expectedVersion },
        }),
      );
    } catch (err) {
      if (!isConditionFailure(err)) throw err;
      const current = await get(ticket.id);
      if (current === null) throw new HttpError(404, 'Ticket not found');
      throw new HttpError(409, 'Ticket was modified by another request. Retry the update.');
    }
  }

  async function remove(id) {
    try {
      await client.send(
        new DeleteCommand({
          TableName: tableName,
          Key: { PK: partitionKey(id), SK: SORT_KEY },
          ConditionExpression: 'attribute_exists(PK)',
        }),
      );
    } catch (err) {
      if (isConditionFailure(err)) throw new HttpError(404, 'Ticket not found');
      throw err;
    }
  }

  async function list({ limit, nextToken } = {}) {
    // Validate before any DynamoDB call.
    let startKey = nextToken === undefined || nextToken === null ? undefined : decodeToken(nextToken);

    // Collect limit + 1 items: the extra one only tells whether another page exists.
    const wanted = limit + 1;
    const collected = [];
    do {
      const input = {
        TableName: tableName,
        IndexName: GSI_NAME,
        KeyConditionExpression: 'GSI1PK = :pk',
        ExpressionAttributeValues: { ':pk': LIST_PARTITION },
        ScanIndexForward: false,
        Limit: wanted - collected.length,
      };
      if (startKey) input.ExclusiveStartKey = startKey;
      const result = await client.send(new QueryCommand(input));
      collected.push(...(result.Items ?? []));
      startKey = result.LastEvaluatedKey;
    } while (collected.length < wanted && startKey);

    const page = collected.slice(0, limit);
    const hasMore = collected.length > limit;
    return {
      items: page.map(toTicket),
      nextToken: hasMore ? encodeToken(page[page.length - 1].GSI1SK) : null,
    };
  }

  return { get, put, replace, delete: remove, list };
}
