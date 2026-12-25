// Lambda entry point. The only module that imports @aws-sdk/*; it is provided by the nodejs24.x
// runtime, so this directory has no node_modules. Every other module receives its dependencies,
// and tests never load this file.
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import {
  DynamoDBDocumentClient,
  GetCommand,
  PutCommand,
  DeleteCommand,
  QueryCommand,
} from '@aws-sdk/lib-dynamodb';
import { createRepository } from './repository.mjs';
import { route } from './router.mjs';
import { ulid } from './ulid.mjs';

// Created once per execution environment, outside the handler.
const client = DynamoDBDocumentClient.from(new DynamoDBClient({}), {
  marshallOptions: { removeUndefinedValues: true },
});

const repo = createRepository({
  client,
  tableName: process.env.TABLE_NAME,
  commands: { GetCommand, PutCommand, DeleteCommand, QueryCommand },
});

export const handler = (event) =>
  route(event, { repo, now: () => new Date().toISOString(), newId: ulid });
