/**
 * @format
 */

import AsyncStorage from '@react-native-async-storage/async-storage';
import {
  ApiError,
  api,
  setBaseUrl,
  setOnUnauthorized,
} from '../src/api/api-client';
import { getToken, setToken } from '../src/api/token-storage';
import { calls, fetchMock, installFetchMock, respond } from './helpers';

installFetchMock();

beforeEach(async () => {
  fetchMock.mockReset();
  await AsyncStorage.clear();
  setBaseUrl('http://api.test');
  setOnUnauthorized(null);
});

describe('request building', () => {
  it('sends a GET to the base URL plus path and unwraps the data envelope', async () => {
    fetchMock.mockReturnValueOnce(respond(200, [{ id: '1' }]));

    await expect(api.get('/api/example')).resolves.toEqual([{ id: '1' }]);

    expect(calls()).toEqual([
      {
        method: 'GET',
        url: 'http://api.test/api/example',
        headers: {},
        body: undefined,
      },
    ]);
    expect(fetchMock.mock.calls[0][1]).not.toHaveProperty('body');
  });

  it('strips trailing slashes from the base URL', async () => {
    setBaseUrl('http://api.test///');
    fetchMock.mockReturnValueOnce(respond(200, null));

    await api.get('/api/example');

    expect(calls()[0].url).toBe('http://api.test/api/example');
  });

  it.each([
    ['post', 'POST'],
    ['put', 'PUT'],
    ['patch', 'PATCH'],
  ] as const)('%s sends a JSON body with a content type', async (fn, method) => {
    fetchMock.mockReturnValueOnce(respond(200, { id: '1', name: 'A' }));

    await expect(api[fn]('/api/example/1', { name: 'A' })).resolves.toEqual({
      id: '1',
      name: 'A',
    });

    expect(calls()[0]).toEqual({
      method,
      url: 'http://api.test/api/example/1',
      headers: { 'Content-Type': 'application/json' },
      body: { name: 'A' },
    });
  });

  it('omits the body and content type when a POST has no payload', async () => {
    fetchMock.mockReturnValueOnce(respond(200, { ok: true }));

    await api.post('/api/thing');

    expect(calls()[0].headers).toEqual({});
    expect(fetchMock.mock.calls[0][1]).not.toHaveProperty('body');
  });

  it('sends DELETE and resolves undefined for a 204 with no body', async () => {
    fetchMock.mockReturnValueOnce(respond(204));

    await expect(api.delete('/api/example/1')).resolves.toBeUndefined();

    expect(calls()[0].method).toBe('DELETE');
  });
});

describe('auth header', () => {
  it('adds a bearer token when one is stored', async () => {
    await setToken('tok-123');
    fetchMock.mockReturnValueOnce(respond(200, null));

    await api.get('/api/auth/session');

    expect(calls()[0].headers).toEqual({ Authorization: 'Bearer tok-123' });
  });

  it('sends no Authorization header when signed out', async () => {
    fetchMock.mockReturnValueOnce(respond(200, null));

    await api.post('/api/auth/request-link', { email: 'a@b.nz' });

    expect(calls()[0].headers).not.toHaveProperty('Authorization');
  });
});

describe('error handling', () => {
  it('maps a rejected fetch to a NETWORK_ERROR with no status', async () => {
    fetchMock.mockRejectedValueOnce(new TypeError('offline'));

    const error = await api.get('/api/example').catch(e => e);

    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({
      name: 'ApiError',
      code: 'NETWORK_ERROR',
      message: 'Network request failed',
      status: undefined,
    });
  });

  it('carries the code, message, status and request id from an error envelope', async () => {
    fetchMock.mockReturnValueOnce(
      respond(422, {
        code: 'VALIDATION_ERROR',
        message: 'Name is too long',
        requestId: 'req-9',
      }),
    );

    const error = await api.post('/api/example', { name: 'x' }).catch(e => e);

    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({
      code: 'VALIDATION_ERROR',
      message: 'Name is too long',
      status: 422,
      requestId: 'req-9',
    });
  });

  it('falls back to INTERNAL_ERROR when the error body is not JSON', async () => {
    fetchMock.mockResolvedValueOnce({
      ok: false,
      status: 502,
      json: () => Promise.reject(new SyntaxError('Unexpected token <')),
    });

    await expect(api.get('/api/example')).rejects.toMatchObject({
      code: 'INTERNAL_ERROR',
      message: 'Request failed with status 502',
      status: 502,
      requestId: undefined,
    });
  });

  it('falls back to INTERNAL_ERROR when the JSON body has no error envelope', async () => {
    fetchMock.mockResolvedValueOnce({
      ok: false,
      status: 500,
      json: () => Promise.resolve({ unexpected: true }),
    });

    await expect(api.get('/api/example')).rejects.toMatchObject({
      code: 'INTERNAL_ERROR',
      message: 'Request failed with status 500',
      status: 500,
    });
  });
});

describe('401 handling', () => {
  it('clears the stored token, notifies the listener and throws UNAUTHORIZED', async () => {
    await setToken('stale');
    const onUnauthorized = jest.fn();
    setOnUnauthorized(onUnauthorized);
    fetchMock.mockReturnValueOnce(
      respond(401, { code: 'UNAUTHORIZED', message: 'Token expired' }),
    );

    await expect(api.get('/api/example')).rejects.toMatchObject({
      code: 'UNAUTHORIZED',
      message: 'Unauthorized',
      status: 401,
    });

    expect(onUnauthorized).toHaveBeenCalledTimes(1);
    await expect(getToken()).resolves.toBeNull();
  });

  it('still clears the token when no listener is registered', async () => {
    await setToken('stale');
    fetchMock.mockReturnValueOnce(respond(401, { code: 'UNAUTHORIZED' }));

    await expect(api.get('/api/example')).rejects.toBeInstanceOf(ApiError);

    await expect(getToken()).resolves.toBeNull();
  });

  it('does not notify the listener for other failures', async () => {
    await setToken('good');
    const onUnauthorized = jest.fn();
    setOnUnauthorized(onUnauthorized);
    fetchMock.mockReturnValueOnce(respond(403, { code: 'FORBIDDEN' }));

    await expect(api.get('/api/example')).rejects.toMatchObject({
      code: 'FORBIDDEN',
      status: 403,
    });

    expect(onUnauthorized).not.toHaveBeenCalled();
    await expect(getToken()).resolves.toBe('good');
  });

  it('stops notifying once the listener is removed', async () => {
    const onUnauthorized = jest.fn();
    setOnUnauthorized(onUnauthorized);
    setOnUnauthorized(null);
    fetchMock.mockReturnValueOnce(respond(401, { code: 'UNAUTHORIZED' }));

    await expect(api.get('/api/example')).rejects.toMatchObject({
      status: 401,
    });

    expect(onUnauthorized).not.toHaveBeenCalled();
  });
});
