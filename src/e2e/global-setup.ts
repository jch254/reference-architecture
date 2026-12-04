import {
  CreateTableCommand,
  DeleteTableCommand,
  DynamoDBClient,
  ResourceNotFoundException,
} from '@aws-sdk/client-dynamodb';

import { DYNAMODB_ENDPOINT, DYNAMODB_TABLE } from './playwright.config';

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

// Recreates the e2e table so every run starts empty.
export default async function globalSetup(): Promise<void> {
  // This deletes a table. Refuse anything that is not DynamoDB Local.
  if (!LOCAL_HOSTS.has(new URL(DYNAMODB_ENDPOINT).hostname)) {
    throw new Error(`End-to-end tests only run against DynamoDB Local. Got endpoint: ${DYNAMODB_ENDPOINT}`);
  }

  const client = new DynamoDBClient({
    endpoint: DYNAMODB_ENDPOINT,
    region: 'us-east-1',
    credentials: { accessKeyId: 'dummy', secretAccessKey: 'dummy' },
    maxAttempts: 1,
  });

  try {
    await client.send(new DeleteTableCommand({ TableName: DYNAMODB_TABLE }));
  } catch (err) {
    if (!(err instanceof ResourceNotFoundException)) {
      throw new Error(
        `DynamoDB Local is not reachable at ${DYNAMODB_ENDPOINT}. Start it with: docker compose up -d dynamodb-local`,
      );
    }
  }

  await client.send(
    new CreateTableCommand({
      TableName: DYNAMODB_TABLE,
      AttributeDefinitions: [
        { AttributeName: 'PK', AttributeType: 'S' },
        { AttributeName: 'SK', AttributeType: 'S' },
      ],
      KeySchema: [
        { AttributeName: 'PK', KeyType: 'HASH' },
        { AttributeName: 'SK', KeyType: 'RANGE' },
      ],
      BillingMode: 'PAY_PER_REQUEST',
    }),
  );
}
