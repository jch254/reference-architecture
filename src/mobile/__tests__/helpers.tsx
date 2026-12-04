/**
 * Shared test helpers. Not a test suite (see testPathIgnorePatterns).
 */

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import React from 'react';
import ReactTestRenderer from 'react-test-renderer';
import { AuthProvider } from '../src/auth/AuthContext';

export type Tree = ReactTestRenderer.ReactTestRenderer;

export const fetchMock = jest.fn();

type Responder = () => Promise<Response>;

/** A response in the API envelope: `{ data }` on success, `{ error }` otherwise. */
export function respond(status: number, payload?: unknown): Promise<Response> {
  const ok = status >= 200 && status < 300;
  return Promise.resolve({
    ok,
    status,
    json: () =>
      status === 204
        ? Promise.reject(new SyntaxError('Unexpected end of JSON input'))
        : Promise.resolve(ok ? { data: payload } : { error: payload }),
  } as Response);
}

export interface RecordedCall {
  method: string;
  url: string;
  headers: Record<string, string>;
  body: unknown;
}

/** Every fetch call so far, in a shape that is easy to assert on. */
export function calls(): RecordedCall[] {
  return fetchMock.mock.calls.map(([url, init]: [string, RequestInit]) => ({
    method: init?.method ?? 'GET',
    url,
    headers: (init?.headers ?? {}) as Record<string, string>,
    body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined,
  }));
}

/**
 * Routes fetch by "METHOD /path". Each route is a responder, so a test can
 * change what a route returns between calls. Unknown routes fail loudly.
 */
export function routeFetch(routes: Record<string, Responder>): void {
  fetchMock.mockImplementation((url: string, init?: RequestInit) => {
    const path = url.replace(/^https?:\/\/[^/]+/, '');
    const key = `${init?.method ?? 'GET'} ${path}`;
    const responder = routes[key];
    if (!responder) {
      return Promise.reject(new Error(`Unexpected request: ${key}`));
    }
    return responder();
  });
}

export function installFetchMock(): void {
  globalThis.fetch = fetchMock as unknown as typeof fetch;
}

export function createTestQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: { retry: false, gcTime: Infinity },
      mutations: { retry: false, gcTime: Infinity },
    },
  });
}

export async function render(element: React.ReactElement): Promise<Tree> {
  let tree!: Tree;
  await ReactTestRenderer.act(async () => {
    tree = ReactTestRenderer.create(element);
  });
  return tree;
}

/** Renders inside the query and auth providers the screens expect. */
export async function renderWithProviders(
  element: React.ReactElement,
  client: QueryClient = createTestQueryClient(),
): Promise<Tree> {
  const tree = await render(
    <QueryClientProvider client={client}>
      <AuthProvider>{element}</AuthProvider>
    </QueryClientProvider>,
  );
  await flush();
  return tree;
}

/** Lets pending promises, timers and query notifications settle. */
export async function flush(): Promise<void> {
  for (let i = 0; i < 3; i += 1) {
    await ReactTestRenderer.act(async () => {
      await new Promise<void>(resolve => setTimeout(resolve, 0));
    });
  }
}

export async function waitFor(
  condition: () => boolean,
  what = 'condition',
): Promise<void> {
  for (let i = 0; i < 100; i += 1) {
    if (condition()) {
      return;
    }
    await ReactTestRenderer.act(async () => {
      await new Promise<void>(resolve => setTimeout(resolve, 5));
    });
  }
  throw new Error(`Timed out waiting for ${what}`);
}

export function allText(tree: Tree): string {
  return tree.root
    .findAll(node => (node.type as unknown) === 'Text')
    .map(node =>
      ([] as unknown[])
        .concat(node.props.children)
        .filter(c => typeof c === 'string' || typeof c === 'number')
        .join(''),
    )
    .join('\n');
}

export function queryByTestId(tree: Tree, testID: string) {
  return tree.root.findAll(node => node.props.testID === testID)[0] ?? null;
}

export function getByTestId(tree: Tree, testID: string) {
  const node = queryByTestId(tree, testID);
  if (!node) {
    throw new Error(`No element with testID "${testID}"`);
  }
  return node;
}

/** True when the control with this testID is rendered and disabled. */
export function isDisabled(tree: Tree, testID: string): boolean {
  return getByTestId(tree, testID).props.disabled === true;
}

/**
 * Presses the control with this testID. Refuses to press a disabled control,
 * as the native Pressable would.
 */
export async function press(tree: Tree, testID: string): Promise<void> {
  const node = getByTestId(tree, testID);
  if (node.props.disabled) {
    throw new Error(`"${testID}" is disabled and cannot be pressed`);
  }
  await ReactTestRenderer.act(async () => {
    node.props.onPress();
  });
}

export async function typeInto(
  tree: Tree,
  testID: string,
  value: string,
): Promise<void> {
  await ReactTestRenderer.act(async () => {
    getByTestId(tree, testID).props.onChangeText(value);
  });
}

export async function unmount(tree: Tree): Promise<void> {
  await ReactTestRenderer.act(async () => {
    tree.unmount();
  });
}

export interface AlertButton {
  text?: string;
  style?: string;
  onPress?: () => void;
}

/** Fake navigation and route props for rendering a screen on its own. */
export function screenProps<P>(params?: Record<string, unknown>) {
  const navigation = {
    navigate: jest.fn(),
    goBack: jest.fn(),
    setParams: jest.fn(),
  };
  const props = {
    navigation,
    route: { key: 'test', name: 'Test', params },
  } as unknown as P;
  return { navigation, props };
}

/**
 * RootNavigator passes an inline component for its loading screen, which
 * React Navigation warns about on every render. Hide that one warning and
 * let every other warning through.
 */
export function silenceInlineComponentWarning(): void {
  let spy: jest.SpyInstance;
  beforeEach(() => {
    const original = console.warn;
    spy = jest.spyOn(console, 'warn').mockImplementation((...args) => {
      if (String(args[0]).includes("inline function for 'component'")) {
        return;
      }
      original(...args);
    });
  });
  afterEach(() => spy.mockRestore());
}
