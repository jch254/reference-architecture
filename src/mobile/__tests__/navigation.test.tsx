/**
 * @format
 */

import AsyncStorage from '@react-native-async-storage/async-storage';
import type { QueryClient } from '@tanstack/react-query';
import React from 'react';
import { ActivityIndicator, Alert } from 'react-native';
import ReactTestRenderer from 'react-test-renderer';
import { setBaseUrl } from '../src/api/api-client';
import { getToken, setToken } from '../src/api/token-storage';
import RootNavigator from '../src/navigation/RootNavigator';
import {
  allText,
  createTestQueryClient,
  fetchMock,
  installFetchMock,
  silenceInlineComponentWarning,
  press,
  queryByTestId,
  renderWithProviders,
  respond,
  routeFetch,
  typeInto,
  unmount,
  waitFor,
  type AlertButton,
  type Tree,
} from './helpers';

installFetchMock();
silenceInlineComponentWarning();

const session = { email: 'cook@example.nz', tenantSlug: 'acme' };
const alpha = {
  id: 'a1',
  name: 'Alpha',
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-02T00:00:00.000Z',
};

let alertSpy: jest.SpyInstance;
let client: QueryClient;
let tree: Tree | null = null;

async function mount() {
  tree = await renderWithProviders(<RootNavigator />, client);
  return tree;
}

function shows(t: Tree, testID: string) {
  return queryByTestId(t, testID) !== null;
}

beforeEach(async () => {
  fetchMock.mockReset();
  await AsyncStorage.clear();
  setBaseUrl('http://api.test');
  client = createTestQueryClient();
  alertSpy = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
});

afterEach(async () => {
  if (tree) {
    await unmount(tree);
    tree = null;
  }
  client.clear();
  alertSpy.mockRestore();
});

it('shows only a spinner while the stored session is being checked', async () => {
  await setToken('tok');
  let answer!: (res: Response) => void;
  routeFetch({
    'GET /api/auth/session': () =>
      new Promise<Response>(resolve => {
        answer = resolve;
      }),
    'GET /api/example': () => respond(200, []),
  });

  const t = await mount();

  expect(t.root.findAllByType(ActivityIndicator)).toHaveLength(1);
  expect(shows(t, 'sign-in-email')).toBe(false);
  expect(shows(t, 'home-create-example')).toBe(false);

  answer(await respond(200, session));
  await waitFor(() => shows(t, 'home-create-example'), 'the Home screen');
});

it('shows the sign-in screen and no app screens when signed out', async () => {
  const t = await mount();

  expect(shows(t, 'sign-in-email')).toBe(true);
  expect(shows(t, 'sign-in-submit')).toBe(true);
  expect(shows(t, 'home-create-example')).toBe(false);
  expect(shows(t, 'home-settings')).toBe(false);
  expect(fetchMock).not.toHaveBeenCalled();
});

it('shows Home and no auth screens when a stored session is valid', async () => {
  await setToken('tok');
  routeFetch({
    'GET /api/auth/session': () => respond(200, session),
    'GET /api/example': () => respond(200, [alpha]),
  });

  const t = await mount();
  await waitFor(() => shows(t, 'home-example-a1'), 'the Home list');

  expect(allText(t)).toContain('Signed in as cook@example.nz');
  expect(shows(t, 'sign-in-email')).toBe(false);
  expect(shows(t, 'verify-token')).toBe(false);
});

it('falls back to sign in when the stored token is rejected', async () => {
  await setToken('expired');
  routeFetch({
    'GET /api/auth/session': () => respond(401, { code: 'UNAUTHORIZED' }),
  });

  const t = await mount();
  await waitFor(() => shows(t, 'sign-in-email'), 'the sign-in screen');

  expect(shows(t, 'home-create-example')).toBe(false);
  await expect(getToken()).resolves.toBeNull();
});

it('walks from sign in through verify to Home, then out again from Settings', async () => {
  routeFetch({
    'POST /api/auth/request-link': () => respond(200, { message: 'sent' }),
    'GET /api/auth/verify?token=otp-1&json=1': () =>
      respond(200, { ok: true, token: 'bearer-1' }),
    'GET /api/auth/session': () => respond(200, session),
    'GET /api/example': () => respond(200, [alpha]),
  });
  const t = await mount();

  await typeInto(t, 'sign-in-email', 'cook@example.nz');
  await press(t, 'sign-in-submit');
  await waitFor(() => shows(t, 'verify-token'), 'the Verify screen');
  expect(allText(t)).toContain('A sign-in link was sent to cook@example.nz.');

  await typeInto(t, 'verify-token', 'otp-1');
  await press(t, 'verify-submit');
  await waitFor(() => shows(t, 'home-example-a1'), 'the Home list');
  expect(shows(t, 'sign-in-email')).toBe(false);
  expect(shows(t, 'verify-token')).toBe(false);
  await expect(getToken()).resolves.toBe('bearer-1');

  await press(t, 'home-settings');
  await waitFor(() => shows(t, 'settings-sign-out'), 'the Settings screen');

  await press(t, 'settings-sign-out');
  const buttons = alertSpy.mock.calls.at(-1)[2] as AlertButton[];
  await ReactTestRenderer.act(async () => {
    buttons.find(b => b.text === 'Sign Out')!.onPress!();
  });
  await waitFor(() => shows(t, 'sign-in-email'), 'the sign-in screen');

  expect(shows(t, 'settings-sign-out')).toBe(false);
  expect(shows(t, 'home-create-example')).toBe(false);
  await expect(getToken()).resolves.toBeNull();
});

it('navigates from Home to the create and detail screens', async () => {
  await setToken('tok');
  routeFetch({
    'GET /api/auth/session': () => respond(200, session),
    'GET /api/example': () => respond(200, [alpha]),
  });
  const t = await mount();
  await waitFor(() => shows(t, 'home-example-a1'), 'the Home list');

  await press(t, 'home-example-a1');
  await waitFor(() => shows(t, 'example-detail-edit'), 'the detail screen');

  await press(t, 'home-create-example');
  await waitFor(() => shows(t, 'example-create-name'), 'the create screen');
});

it('returns to sign in when a request made while signed in gets a 401', async () => {
  await setToken('tok');
  let listStatus = 200;
  routeFetch({
    'GET /api/auth/session': () => respond(200, session),
    'GET /api/example': () =>
      listStatus === 200
        ? respond(200, [alpha])
        : respond(401, { code: 'UNAUTHORIZED' }),
  });
  const t = await mount();
  await waitFor(() => shows(t, 'home-example-a1'), 'the Home list');

  listStatus = 401;
  await ReactTestRenderer.act(async () => {
    await client.invalidateQueries({ queryKey: ['examples'] });
  });
  await waitFor(() => shows(t, 'sign-in-email'), 'the sign-in screen');

  expect(shows(t, 'home-create-example')).toBe(false);
  await expect(getToken()).resolves.toBeNull();
});
