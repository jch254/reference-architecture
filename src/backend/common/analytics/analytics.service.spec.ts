import { requestContextStore } from '../context/request-context.store';
import { DynamoDbService } from '../dynamodb/dynamodb.service';
import { AnalyticsService } from './analytics.service';

describe('AnalyticsService', () => {
  const timestamp = Date.UTC(2026, 4, 17, 12, 0, 0);
  let service: AnalyticsService;
  let mockDb: { putItem: jest.Mock };

  beforeEach(() => {
    mockDb = { putItem: jest.fn().mockResolvedValue(undefined) };
    service = new AnalyticsService(mockDb as unknown as DynamoDbService);
    jest.spyOn(Date, 'now').mockReturnValue(timestamp);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('stores an event keyed by tenant, time, name and request', async () => {
    await requestContextStore.run(
      {
        requestId: 'req-1',
        tenantSlug: 'tenant-a',
        user: { email: 'user@example.com', tenantSlug: 'tenant-a' },
      },
      () => service.track('example_created', { exampleId: 'ex-1', count: 2, first: true }),
    );

    expect(mockDb.putItem).toHaveBeenCalledTimes(1);
    expect(mockDb.putItem).toHaveBeenCalledWith('test-table', {
      PK: 'TENANT#tenant-a',
      SK: `EVENT#${timestamp}#example_created#req-1`,
      entityType: 'EVENT',
      eventName: 'example_created',
      timestamp,
      requestId: 'req-1',
      userEmail: 'user@example.com',
      metadata: { exampleId: 'ex-1', count: 2, first: true },
      createdAt: '2026-05-17T12:00:00.000Z',
      updatedAt: '2026-05-17T12:00:00.000Z',
    });
  });

  it('omits the metadata attribute when none is given', async () => {
    await requestContextStore.run(
      { requestId: 'req-1', tenantSlug: 'tenant-a', user: null },
      () => service.track('page_view'),
    );

    const [, item] = mockDb.putItem.mock.calls[0];
    expect(item).not.toHaveProperty('metadata');
  });

  it('records an unauthenticated request with an unknown user', async () => {
    await requestContextStore.run(
      { requestId: 'req-1', tenantSlug: 'tenant-a', user: null },
      () => service.track('link_requested'),
    );

    expect(mockDb.putItem.mock.calls[0][1]).toMatchObject({
      PK: 'TENANT#tenant-a',
      userEmail: 'unknown',
    });
  });

  it('falls back to unknown tenant and request outside a request context', async () => {
    await service.track('background_job');

    expect(mockDb.putItem.mock.calls[0][1]).toMatchObject({
      PK: 'TENANT#unknown',
      SK: `EVENT#${timestamp}#background_job#unknown`,
      requestId: 'unknown',
      userEmail: 'unknown',
    });
  });

  it('falls back to the unknown tenant before the tenant has been resolved', async () => {
    await requestContextStore.run(
      { requestId: 'req-1', tenantSlug: '', user: null },
      () => service.track('early_event'),
    );

    expect(mockDb.putItem.mock.calls[0][1].PK).toBe('TENANT#unknown');
  });

  it('writes concurrent events to the partition of the tenant that raised them', async () => {
    const trackAs = (tenantSlug: string) =>
      requestContextStore.run(
        { requestId: `req-${tenantSlug}`, tenantSlug, user: null },
        async () => {
          await new Promise((resolve) => setImmediate(resolve));
          await service.track('example_created');
        },
      );

    await Promise.all([trackAs('tenant-a'), trackAs('tenant-b')]);

    const keys = mockDb.putItem.mock.calls.map(([, item]) => [item.PK, item.requestId]);
    expect(keys).toHaveLength(2);
    expect(keys).toEqual(
      expect.arrayContaining([
        ['TENANT#tenant-a', 'req-tenant-a'],
        ['TENANT#tenant-b', 'req-tenant-b'],
      ]),
    );
  });

  it('never fails the caller when the write fails', async () => {
    mockDb.putItem.mockRejectedValue(new Error('DynamoDB unavailable'));

    await expect(
      requestContextStore.run(
        { requestId: 'req-1', tenantSlug: 'tenant-a', user: null },
        () => service.track('example_created'),
      ),
    ).resolves.toBeUndefined();
    expect(mockDb.putItem).toHaveBeenCalledTimes(1);
  });
});
