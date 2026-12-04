import { Logger } from '@nestjs/common';
import { EventEmitter } from 'events';

import { RequestContext } from './identity.types';
import { RequestContextMiddleware } from './request-context.middleware';
import { requestContextStore } from './request-context.store';

type MockRequest = {
  headers: Record<string, string>;
  method: string;
  originalUrl: string;
  requestId?: string;
};

function createRequest(overrides: Partial<MockRequest> = {}): MockRequest {
  return {
    headers: {},
    method: 'GET',
    originalUrl: '/api/example',
    ...overrides,
  };
}

function createResponse(statusCode = 200) {
  const res = new EventEmitter() as EventEmitter & {
    statusCode: number;
    setHeader: jest.Mock;
  };
  res.statusCode = statusCode;
  res.setHeader = jest.fn();
  return res;
}

describe('RequestContextMiddleware', () => {
  let middleware: RequestContextMiddleware;
  let logWarn: jest.SpyInstance;
  let logError: jest.SpyInstance;

  beforeEach(() => {
    middleware = new RequestContextMiddleware();
    logWarn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    logError = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  describe('request id', () => {
    it('reuses an incoming x-request-id and echoes it on the response', () => {
      const req = createRequest({ headers: { 'x-request-id': 'upstream-id-1' } });
      const res = createResponse();

      middleware.use(req as never, res as never, jest.fn());

      expect(req.requestId).toBe('upstream-id-1');
      expect(res.setHeader).toHaveBeenCalledWith('x-request-id', 'upstream-id-1');
    });

    it('generates a short id when the request has none', () => {
      const req = createRequest();
      const res = createResponse();

      middleware.use(req as never, res as never, jest.fn());

      expect(req.requestId).toMatch(/^[a-f0-9]{8}$/);
      expect(res.setHeader).toHaveBeenCalledWith('x-request-id', req.requestId);
    });

    it('generates a different id for each request', () => {
      const first = createRequest();
      const second = createRequest();

      middleware.use(first as never, createResponse() as never, jest.fn());
      middleware.use(second as never, createResponse() as never, jest.fn());

      expect(first.requestId).not.toBe(second.requestId);
    });
  });

  describe('request context store', () => {
    it('runs the rest of the request inside a fresh, unauthenticated context', () => {
      const req = createRequest({ headers: { 'x-request-id': 'req-ctx' } });
      let seen: RequestContext | undefined;
      const next = jest.fn(() => {
        seen = requestContextStore.getStore();
      });

      middleware.use(req as never, createResponse() as never, next);

      expect(next).toHaveBeenCalledTimes(1);
      expect(seen).toEqual({
        requestId: 'req-ctx',
        tenantSlug: '',
        user: null,
        principal: null,
      });
      expect(requestContextStore.getStore()).toBeUndefined();
    });

    it('gives each request its own context so one cannot see the other tenant or user', async () => {
      const seen: Record<string, RequestContext | undefined> = {};

      const handle = (requestId: string, tenantSlug: string) =>
        new Promise<void>((resolve) => {
          const req = createRequest({ headers: { 'x-request-id': requestId } });
          middleware.use(req as never, createResponse() as never, () => {
            const store = requestContextStore.getStore()!;
            store.tenantSlug = tenantSlug;
            store.user = { email: `user@${tenantSlug}.com`, tenantSlug };
            // Read back after yielding, as a real async handler would.
            setImmediate(() => {
              seen[requestId] = requestContextStore.getStore();
              resolve();
            });
          });
        });

      await Promise.all([handle('req-a', 'tenant-a'), handle('req-b', 'tenant-b')]);

      expect(seen['req-a']).toMatchObject({
        requestId: 'req-a',
        tenantSlug: 'tenant-a',
        user: { email: 'user@tenant-a.com' },
      });
      expect(seen['req-b']).toMatchObject({
        requestId: 'req-b',
        tenantSlug: 'tenant-b',
        user: { email: 'user@tenant-b.com' },
      });
    });
  });

  describe('access logging', () => {
    function finish(statusCode: number, overrides: Partial<MockRequest> = {}) {
      const req = createRequest({ headers: { 'x-request-id': 'req-log' }, ...overrides });
      const res = createResponse(200);

      middleware.use(req as never, res as never, jest.fn());
      // The status is only known once the handler has run.
      res.statusCode = statusCode;
      res.emit('finish');
    }

    it.each([200, 204, 302, 399])('does not log a %i response', (statusCode) => {
      finish(statusCode);

      expect(logWarn).not.toHaveBeenCalled();
      expect(logError).not.toHaveBeenCalled();
    });

    it.each([400, 401, 404, 429, 499])('logs a %i response as a warning', (statusCode) => {
      finish(statusCode, { method: 'POST', originalUrl: '/api/auth/request-link' });

      expect(logError).not.toHaveBeenCalled();
      expect(logWarn).toHaveBeenCalledTimes(1);
      expect(logWarn.mock.calls[0][0]).toMatch(
        new RegExp(`^\\[reqId=req-log\\] POST /api/auth/request-link ${statusCode} \\d+ms$`),
      );
    });

    it.each([500, 503])('logs a %i response as an error', (statusCode) => {
      finish(statusCode);

      expect(logWarn).not.toHaveBeenCalled();
      expect(logError).toHaveBeenCalledTimes(1);
      expect(logError.mock.calls[0][0]).toMatch(
        new RegExp(`^\\[reqId=req-log\\] GET /api/example ${statusCode} \\d+ms$`),
      );
    });

    it('never logs health checks, even when they fail', () => {
      finish(503, { originalUrl: '/api/health' });

      expect(logWarn).not.toHaveBeenCalled();
      expect(logError).not.toHaveBeenCalled();
    });

    it('reports how long the request took', () => {
      const now = jest.spyOn(Date, 'now').mockReturnValue(1_000);
      const req = createRequest({ headers: { 'x-request-id': 'req-slow' } });
      const res = createResponse(500);

      middleware.use(req as never, res as never, jest.fn());
      now.mockReturnValue(1_250);
      res.emit('finish');

      expect(logError).toHaveBeenCalledWith('[reqId=req-slow] GET /api/example 500 250ms');
    });
  });
});
