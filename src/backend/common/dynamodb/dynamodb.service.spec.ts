import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import {
  DeleteCommand,
  DynamoDBDocumentClient,
  GetCommand,
  PutCommand,
  QueryCommand,
  TransactWriteCommand,
  UpdateCommand,
} from '@aws-sdk/lib-dynamodb';
import { ConfigService } from '@nestjs/config';

import { DynamoDbService } from './dynamodb.service';

// Replace the low-level client so nothing can resolve credentials or open a
// connection. Commands stay real so their inputs can be inspected.
jest.mock('@aws-sdk/client-dynamodb', () => ({
  ...jest.requireActual('@aws-sdk/client-dynamodb'),
  DynamoDBClient: jest.fn(),
}));

describe('DynamoDbService', () => {
  let send: jest.Mock;
  let fromSpy: jest.SpyInstance;

  function createService(env: Record<string, string | undefined> = {}): DynamoDbService {
    const configService = {
      get: jest.fn((key: string) => env[key]),
    } as unknown as ConfigService;

    return new DynamoDbService(configService);
  }

  /** The single command sent to the document client. */
  function sentCommand<T>(type: new (...args: never[]) => T): T & { input: Record<string, unknown> } {
    expect(send).toHaveBeenCalledTimes(1);
    const [command] = send.mock.calls[0];
    expect(command).toBeInstanceOf(type);
    return command;
  }

  beforeEach(() => {
    send = jest.fn().mockResolvedValue({});
    (DynamoDBClient as unknown as jest.Mock).mockClear();
    fromSpy = jest
      .spyOn(DynamoDBDocumentClient, 'from')
      .mockReturnValue({ send } as unknown as DynamoDBDocumentClient);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  describe('client configuration', () => {
    it('uses the configured region with the default credential chain', () => {
      createService({ AWS_REGION: 'ap-southeast-2' });

      expect(DynamoDBClient).toHaveBeenCalledTimes(1);
      expect(DynamoDBClient).toHaveBeenCalledWith({ region: 'ap-southeast-2' });
    });

    it('falls back to us-east-1 when no region is configured', () => {
      createService();

      expect(DynamoDBClient).toHaveBeenCalledWith({ region: 'us-east-1' });
    });

    it('points at a local endpoint with dummy credentials when DYNAMODB_ENDPOINT is set', () => {
      createService({
        AWS_REGION: 'us-east-1',
        DYNAMODB_ENDPOINT: 'http://localhost:8000',
      });

      expect(DynamoDBClient).toHaveBeenCalledWith({
        region: 'us-east-1',
        endpoint: 'http://localhost:8000',
        credentials: { accessKeyId: 'dummy', secretAccessKey: 'dummy' },
      });
    });

    it('strips undefined values and converts empty values when marshalling', () => {
      createService();

      expect(fromSpy).toHaveBeenCalledWith(
        (DynamoDBClient as unknown as jest.Mock).mock.instances[0],
        {
          marshallOptions: {
            removeUndefinedValues: true,
            convertEmptyValues: true,
          },
        },
      );
    });
  });

  describe('getItem', () => {
    const key = { PK: 'TENANT#tenant-a', SK: 'USER#user-1' };

    it('returns the stored item for the key', async () => {
      const item = { ...key, email: 'user@example.com' };
      send.mockResolvedValue({ Item: item });

      await expect(createService().getItem('app-table', key)).resolves.toEqual(item);
      expect(sentCommand(GetCommand).input).toEqual({
        TableName: 'app-table',
        Key: key,
        ConsistentRead: false,
      });
    });

    it('returns null when the item does not exist', async () => {
      send.mockResolvedValue({});

      await expect(createService().getItem('app-table', key)).resolves.toBeNull();
    });

    it('requests a strongly consistent read when asked', async () => {
      await createService().getItem('app-table', key, true);

      expect(sentCommand(GetCommand).input.ConsistentRead).toBe(true);
    });

    it('propagates client errors', async () => {
      send.mockRejectedValue(new Error('ProvisionedThroughputExceededException'));

      await expect(createService().getItem('app-table', key)).rejects.toThrow(
        'ProvisionedThroughputExceededException',
      );
    });
  });

  describe('putItem', () => {
    it('writes the item to the table', async () => {
      const item = { PK: 'TENANT#tenant-a', SK: 'USER#user-1', email: 'user@example.com' };

      await expect(createService().putItem('app-table', item)).resolves.toBeUndefined();
      expect(sentCommand(PutCommand).input).toEqual({ TableName: 'app-table', Item: item });
    });
  });

  describe('transactWrite', () => {
    it('sends every item in one transaction', async () => {
      const items = [
        {
          Put: {
            TableName: 'app-table',
            Item: { PK: 'TENANT#tenant-a', SK: 'USER#user-1' },
            ConditionExpression: 'attribute_not_exists(PK)',
          },
        },
        {
          Put: {
            TableName: 'app-table',
            Item: { PK: 'TENANT#tenant-a', SK: 'USER_IDENTITY#oidc#hash' },
          },
        },
      ];

      await createService().transactWrite(items);

      expect(sentCommand(TransactWriteCommand).input).toEqual({ TransactItems: items });
    });

    it('propagates a cancelled transaction to the caller', async () => {
      const cancelled = Object.assign(new Error('Transaction cancelled'), {
        name: 'TransactionCanceledException',
      });
      send.mockRejectedValue(cancelled);

      await expect(createService().transactWrite([])).rejects.toBe(cancelled);
    });
  });

  describe('updateItem', () => {
    const key = { PK: 'TENANT#tenant-a', SK: 'TENANT_ADMIN' };

    it('returns the updated attributes', async () => {
      const updated = { ...key, sessionVersion: 'v2' };
      send.mockResolvedValue({ Attributes: updated });

      await expect(
        createService().updateItem(
          'app-table',
          key,
          'SET #n = :n',
          { ':n': 'New name' },
          { '#n': 'name' },
        ),
      ).resolves.toEqual(updated);
      expect(sentCommand(UpdateCommand).input).toEqual({
        TableName: 'app-table',
        Key: key,
        UpdateExpression: 'SET #n = :n',
        ExpressionAttributeValues: { ':n': 'New name' },
        ExpressionAttributeNames: { '#n': 'name' },
        ReturnValues: 'ALL_NEW',
      });
    });

    it('returns null when the update returns no attributes', async () => {
      send.mockResolvedValue({});

      await expect(
        createService().updateItem('app-table', key, 'SET sessionVersion = :sv', { ':sv': 'v2' }),
      ).resolves.toBeNull();
      expect(sentCommand(UpdateCommand).input.ExpressionAttributeNames).toBeUndefined();
    });
  });

  describe('query', () => {
    const values = { ':pk': 'TENANT#tenant-a', ':skPrefix': 'USER#' };

    it('returns the matching items', async () => {
      const items = [
        { PK: 'TENANT#tenant-a', SK: 'USER#1' },
        { PK: 'TENANT#tenant-a', SK: 'USER#2' },
      ];
      send.mockResolvedValue({ Items: items });

      await expect(
        createService().query('app-table', 'PK = :pk AND begins_with(SK, :skPrefix)', values),
      ).resolves.toEqual(items);
      expect(sentCommand(QueryCommand).input).toEqual({
        TableName: 'app-table',
        KeyConditionExpression: 'PK = :pk AND begins_with(SK, :skPrefix)',
        ExpressionAttributeValues: values,
        IndexName: undefined,
        Limit: undefined,
        ScanIndexForward: undefined,
        ExpressionAttributeNames: undefined,
      });
    });

    it('returns an empty array when the response has no Items', async () => {
      send.mockResolvedValue({});

      await expect(createService().query('app-table', 'PK = :pk', values)).resolves.toEqual([]);
    });

    it('passes index, limit, ordering and attribute names through', async () => {
      await createService().query('app-table', '#pk = :pk', values, {
        indexName: 'GSI1',
        limit: 25,
        scanIndexForward: false,
        expressionAttributeNames: { '#pk': 'PK' },
      });

      expect(sentCommand(QueryCommand).input).toMatchObject({
        IndexName: 'GSI1',
        Limit: 25,
        ScanIndexForward: false,
        ExpressionAttributeNames: { '#pk': 'PK' },
      });
    });
  });

  describe('deleteItem', () => {
    it('deletes the item with the given key', async () => {
      const key = { PK: 'TENANT#tenant-a', SK: 'AUTH_TOKEN#user@example.com' };

      await expect(createService().deleteItem('app-table', key)).resolves.toBeUndefined();
      expect(sentCommand(DeleteCommand).input).toEqual({ TableName: 'app-table', Key: key });
    });
  });
});
