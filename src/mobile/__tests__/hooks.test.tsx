/**
 * @format
 */

import AsyncStorage from '@react-native-async-storage/async-storage';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import React from 'react';
import ReactTestRenderer from 'react-test-renderer';
import { setBaseUrl } from '../src/api/api-client';
import {
  useCreateExample,
  useDeleteExample,
  useExample,
  useExamples,
  useSession,
  useUpdateExample,
} from '../src/api/hooks';
import {
  calls,
  createTestQueryClient,
  fetchMock,
  installFetchMock,
  render,
  respond,
  routeFetch,
  unmount,
  waitFor,
  type Tree,
} from './helpers';

installFetchMock();

const alpha = {
  id: 'a1',
  name: 'Alpha',
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-02T00:00:00.000Z',
};
const beta = { ...alpha, id: 'b2', name: 'Beta' };

let client: QueryClient;
let tree: Tree | null = null;

/** Renders a hook and returns a getter for its latest result. */
async function renderHook<T>(useHook: () => T): Promise<() => T> {
  let latest!: T;
  function Probe() {
    latest = useHook();
    return null;
  }
  tree = await render(
    <QueryClientProvider client={client}>
      <Probe />
    </QueryClientProvider>,
  );
  return () => latest;
}

function requestsTo(method: string, path: string) {
  return calls().filter(
    c => c.method === method && c.url === `http://api.test${path}`,
  );
}

beforeEach(async () => {
  fetchMock.mockReset();
  await AsyncStorage.clear();
  setBaseUrl('http://api.test');
  client = createTestQueryClient();
});

afterEach(async () => {
  if (tree) {
    await unmount(tree);
    tree = null;
  }
  client.clear();
});

describe('queries', () => {
  it('useSession loads the current session', async () => {
    routeFetch({
      'GET /api/auth/session': () =>
        respond(200, { email: 'cook@example.nz', tenantSlug: 'acme' }),
    });

    const result = await renderHook(() => useSession());
    expect(result().isLoading).toBe(true);
    await waitFor(() => result().isSuccess, 'session');

    expect(result().data).toEqual({
      email: 'cook@example.nz',
      tenantSlug: 'acme',
    });
  });

  it('useSession surfaces the API error', async () => {
    routeFetch({
      'GET /api/auth/session': () =>
        respond(500, { code: 'INTERNAL_ERROR', message: 'Boom' }),
    });

    const result = await renderHook(() => useSession());
    await waitFor(() => result().isError, 'session error');

    expect(result().error).toMatchObject({ message: 'Boom', status: 500 });
    expect(result().data).toBeUndefined();
  });

  it('useExamples loads the list', async () => {
    routeFetch({ 'GET /api/example': () => respond(200, [alpha, beta]) });

    const result = await renderHook(() => useExamples());
    await waitFor(() => result().isSuccess, 'examples');

    expect(result().data).toEqual([alpha, beta]);
  });

  it('useExample picks the matching item out of the list', async () => {
    routeFetch({ 'GET /api/example': () => respond(200, [alpha, beta]) });

    const result = await renderHook(() => useExample('b2'));
    await waitFor(() => result().isSuccess, 'example');

    expect(result().data).toEqual(beta);
  });

  it('useExample yields no data when the id is not in the list', async () => {
    routeFetch({ 'GET /api/example': () => respond(200, [alpha]) });

    const result = await renderHook(() => useExample('missing'));
    await waitFor(() => result().isSuccess, 'example');

    expect(result().data).toBeUndefined();
  });
});

describe('mutations', () => {
  /** Mounts the list alongside a mutation so invalidation can be observed. */
  async function renderWithList<M>(useMutationHook: () => M) {
    const result = await renderHook(() => ({
      list: useExamples(),
      mutation: useMutationHook(),
    }));
    await waitFor(() => result().list.isSuccess, 'initial list');
    expect(requestsTo('GET', '/api/example')).toHaveLength(1);
    return result;
  }

  it('useCreateExample posts the name and refetches the list', async () => {
    let list = [alpha];
    routeFetch({
      'GET /api/example': () => respond(200, list),
      'POST /api/example': () => {
        list = [alpha, beta];
        return respond(201, beta);
      },
    });
    const result = await renderWithList(() => useCreateExample());

    let created: unknown;
    await ReactTestRenderer.act(async () => {
      created = await result().mutation.mutateAsync('Beta');
    });

    expect(created).toEqual(beta);
    expect(requestsTo('POST', '/api/example')[0].body).toEqual({
      name: 'Beta',
    });
    await waitFor(() => result().list.data?.length === 2, 'refetched list');
    expect(requestsTo('GET', '/api/example')).toHaveLength(2);
  });

  it('useUpdateExample patches the item and refetches the list', async () => {
    let list = [alpha];
    routeFetch({
      'GET /api/example': () => respond(200, list),
      'PATCH /api/example/a1': () => {
        list = [{ ...alpha, name: 'Renamed' }];
        return respond(200, list[0]);
      },
    });
    const result = await renderWithList(() => useUpdateExample());

    await ReactTestRenderer.act(async () => {
      await result().mutation.mutateAsync({ id: 'a1', name: 'Renamed' });
    });

    expect(requestsTo('PATCH', '/api/example/a1')[0].body).toEqual({
      name: 'Renamed',
    });
    await waitFor(
      () => result().list.data?.[0].name === 'Renamed',
      'refetched list',
    );
  });

  it('useDeleteExample deletes the item and refetches the list', async () => {
    let list = [alpha, beta];
    routeFetch({
      'GET /api/example': () => respond(200, list),
      'DELETE /api/example/a1': () => {
        list = [beta];
        return respond(200, { id: 'a1' });
      },
    });
    const result = await renderWithList(() => useDeleteExample());

    await ReactTestRenderer.act(async () => {
      await result().mutation.mutateAsync('a1');
    });

    expect(requestsTo('DELETE', '/api/example/a1')).toHaveLength(1);
    await waitFor(() => result().list.data?.length === 1, 'refetched list');
    expect(result().list.data).toEqual([beta]);
  });

  it('a failed mutation rejects and leaves the list alone', async () => {
    routeFetch({
      'GET /api/example': () => respond(200, [alpha]),
      'POST /api/example': () =>
        respond(409, { code: 'CONFLICT', message: 'Name taken' }),
    });
    const result = await renderWithList(() => useCreateExample());

    let caught: unknown;
    await ReactTestRenderer.act(async () => {
      caught = await result()
        .mutation.mutateAsync('Alpha')
        .catch(e => e);
    });

    expect(caught).toMatchObject({ code: 'CONFLICT', message: 'Name taken' });
    await waitFor(() => result().mutation.isError, 'mutation error state');
    expect(requestsTo('GET', '/api/example')).toHaveLength(1);
    expect(result().list.data).toEqual([alpha]);
  });
});
