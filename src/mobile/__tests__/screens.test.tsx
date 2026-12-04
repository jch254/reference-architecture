/**
 * @format
 */

import AsyncStorage from '@react-native-async-storage/async-storage';
import type { QueryClient } from '@tanstack/react-query';
import React from 'react';
import { ActivityIndicator, Alert, RefreshControl } from 'react-native';
import ReactTestRenderer from 'react-test-renderer';
import { setBaseUrl } from '../src/api/api-client';
import { getToken, setToken } from '../src/api/token-storage';
import { useAuth } from '../src/auth/AuthContext';
import ExampleCreateScreen from '../src/screens/ExampleCreateScreen';
import ExampleDetailScreen from '../src/screens/ExampleDetailScreen';
import HomeScreen from '../src/screens/HomeScreen';
import SettingsScreen from '../src/screens/SettingsScreen';
import {
  allText,
  calls,
  createTestQueryClient,
  fetchMock,
  getByTestId,
  installFetchMock,
  isDisabled,
  press,
  queryByTestId,
  renderWithProviders,
  respond,
  routeFetch,
  screenProps,
  typeInto,
  unmount,
  waitFor,
  type AlertButton,
  type Tree,
} from './helpers';

installFetchMock();

const alpha = {
  id: 'a1',
  name: 'Alpha',
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-02-03T04:05:06.000Z',
};
const beta = { ...alpha, id: 'b2', name: 'Beta' };
const session = { email: 'cook@example.nz', tenantSlug: 'acme' };

let alertSpy: jest.SpyInstance;
let client: QueryClient;
let tree: Tree | null = null;

function deferred() {
  let resolve!: (res: Response) => void;
  const promise = new Promise<Response>(r => {
    resolve = r;
  });
  return { promise, resolve };
}

function requestsTo(method: string, path: string) {
  return calls().filter(
    c => c.method === method && c.url === `http://api.test${path}`,
  );
}

/** Presses a button of the most recent Alert by its label. */
async function pressAlertButton(label: string) {
  const buttons = alertSpy.mock.calls.at(-1)[2] as AlertButton[];
  const button = buttons.find(b => b.text === label);
  if (!button) {
    throw new Error(`Alert has no "${label}" button`);
  }
  await ReactTestRenderer.act(async () => {
    button.onPress?.();
  });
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

describe('HomeScreen', () => {
  type Props = React.ComponentProps<typeof HomeScreen>;

  async function mount() {
    const { navigation, props } = screenProps<Props>();
    tree = await renderWithProviders(<HomeScreen {...props} />, client);
    return { tree, navigation };
  }

  it('shows spinners while the session and the list are loading', async () => {
    const pendingSession = deferred();
    const pendingList = deferred();
    routeFetch({
      'GET /api/auth/session': () => pendingSession.promise,
      'GET /api/example': () => pendingList.promise,
    });

    const { tree: t } = await mount();

    expect(t.root.findAllByType(ActivityIndicator)).toHaveLength(2);
    expect(allText(t)).not.toContain('No examples yet');
    expect(queryByTestId(t, 'home-list')).toBeNull();

    pendingSession.resolve(await respond(200, session));
    pendingList.resolve(await respond(200, []));
    await waitFor(
      () => t.root.findAllByType(ActivityIndicator).length === 0,
      'loading to finish',
    );
  });

  it('shows who is signed in and lists the examples', async () => {
    routeFetch({
      'GET /api/auth/session': () => respond(200, session),
      'GET /api/example': () => respond(200, [alpha, beta]),
    });

    const { tree: t } = await mount();
    await waitFor(() => queryByTestId(t, 'home-list') !== null, 'the list');

    const text = allText(t);
    expect(text).toContain('Signed in as cook@example.nz');
    expect(text).toContain('Alpha');
    expect(text).toContain('Beta');
    expect(text).not.toContain('No examples yet');
    expect(getByTestId(t, 'home-list').props.data).toEqual([alpha, beta]);
  });

  it('opens the detail screen for the pressed example', async () => {
    routeFetch({
      'GET /api/auth/session': () => respond(200, session),
      'GET /api/example': () => respond(200, [alpha, beta]),
    });
    const { tree: t, navigation } = await mount();
    await waitFor(() => queryByTestId(t, 'home-example-b2') !== null, 'rows');

    await press(t, 'home-example-b2');

    expect(navigation.navigate).toHaveBeenCalledWith('ExampleDetail', {
      id: 'b2',
      name: 'Beta',
    });
  });

  it('shows the empty state when there are no examples', async () => {
    routeFetch({
      'GET /api/auth/session': () => respond(200, session),
      'GET /api/example': () => respond(200, []),
    });

    const { tree: t } = await mount();
    await waitFor(() => allText(t).includes('No examples yet'), 'empty state');

    expect(queryByTestId(t, 'home-list')).toBeNull();
    expect(allText(t)).not.toContain('Failed to load examples');
  });

  it('shows error messages when the session and the list fail to load', async () => {
    routeFetch({
      'GET /api/auth/session': () => respond(500, { code: 'INTERNAL_ERROR' }),
      'GET /api/example': () => respond(500, { code: 'INTERNAL_ERROR' }),
    });

    const { tree: t } = await mount();
    await waitFor(
      () => allText(t).includes('Failed to load examples'),
      'error state',
    );

    const text = allText(t);
    expect(text).toContain('Failed to load session');
    expect(text).not.toContain('Signed in as');
    expect(text).not.toContain('No examples yet');
    expect(queryByTestId(t, 'home-list')).toBeNull();
  });

  it('opens the create screen from the add button', async () => {
    routeFetch({
      'GET /api/auth/session': () => respond(200, session),
      'GET /api/example': () => respond(200, []),
    });
    const { tree: t, navigation } = await mount();

    await press(t, 'home-create-example');

    expect(navigation.navigate).toHaveBeenCalledWith('ExampleCreate');
  });

  it('refetches the list on pull to refresh', async () => {
    let list = [alpha];
    routeFetch({
      'GET /api/auth/session': () => respond(200, session),
      'GET /api/example': () => respond(200, list),
    });
    const { tree: t } = await mount();
    await waitFor(() => allText(t).includes('Alpha'), 'the list');

    list = [alpha, beta];
    await ReactTestRenderer.act(async () => {
      t.root.findByType(RefreshControl).props.onRefresh();
    });
    await waitFor(() => allText(t).includes('Beta'), 'the refreshed list');

    expect(requestsTo('GET', '/api/example')).toHaveLength(2);
    expect(t.root.findByType(RefreshControl).props.refreshing).toBe(false);
  });
});

describe('ExampleCreateScreen', () => {
  type Props = React.ComponentProps<typeof ExampleCreateScreen>;

  async function mount() {
    const { navigation, props } = screenProps<Props>();
    tree = await renderWithProviders(<ExampleCreateScreen {...props} />, client);
    return { tree, navigation };
  }

  it('requires a name', async () => {
    const { tree: t, navigation } = await mount();

    await typeInto(t, 'example-create-name', '   ');
    await press(t, 'example-create-submit');

    expect(alertSpy).toHaveBeenCalledWith('Validation', 'Name is required');
    expect(fetchMock).not.toHaveBeenCalled();
    expect(navigation.goBack).not.toHaveBeenCalled();
  });

  it('creates the example with the trimmed name and goes back', async () => {
    routeFetch({ 'POST /api/example': () => respond(201, alpha) });
    const { tree: t, navigation } = await mount();

    await typeInto(t, 'example-create-name', '  Alpha ');
    await press(t, 'example-create-submit');
    await waitFor(() => navigation.goBack.mock.calls.length > 0, 'go back');

    expect(requestsTo('POST', '/api/example')).toEqual([
      expect.objectContaining({ body: { name: 'Alpha' } }),
    ]);
    expect(navigation.goBack).toHaveBeenCalledTimes(1);
    expect(alertSpy).not.toHaveBeenCalled();
  });

  it('disables the button while the request is in flight', async () => {
    const pending = deferred();
    routeFetch({ 'POST /api/example': () => pending.promise });
    const { tree: t, navigation } = await mount();

    await typeInto(t, 'example-create-name', 'Alpha');
    await press(t, 'example-create-submit');
    await waitFor(() => isDisabled(t, 'example-create-submit'), 'creating');
    expect(allText(t)).toContain('Creating…');

    pending.resolve(await respond(201, alpha));
    await waitFor(() => navigation.goBack.mock.calls.length > 0, 'go back');
    expect(requestsTo('POST', '/api/example')).toHaveLength(1);
  });

  it('shows the API message and stays on the screen when creation fails', async () => {
    routeFetch({
      'POST /api/example': () =>
        respond(409, { code: 'CONFLICT', message: 'Name already used' }),
    });
    const { tree: t, navigation } = await mount();

    await typeInto(t, 'example-create-name', 'Alpha');
    await press(t, 'example-create-submit');
    await waitFor(() => alertSpy.mock.calls.length > 0, 'error alert');

    expect(alertSpy).toHaveBeenCalledWith('Error', 'Name already used');
    expect(navigation.goBack).not.toHaveBeenCalled();
    expect(getByTestId(t, 'example-create-name').props.value).toBe('Alpha');
    await waitFor(() => !isDisabled(t, 'example-create-submit'), 'idle');
  });
});

describe('ExampleDetailScreen', () => {
  type Props = React.ComponentProps<typeof ExampleDetailScreen>;

  async function mount(id = 'a1') {
    const { navigation, props } = screenProps<Props>({ id, name: 'Alpha' });
    tree = await renderWithProviders(<ExampleDetailScreen {...props} />, client);
    return { tree, navigation };
  }

  async function mountLoaded() {
    const mounted = await mount();
    await waitFor(
      () => queryByTestId(mounted.tree, 'example-detail-edit') !== null,
      'the example',
    );
    return mounted;
  }

  it('shows a spinner, then the example details', async () => {
    const pending = deferred();
    routeFetch({ 'GET /api/example': () => pending.promise });

    const { tree: t } = await mount();
    expect(t.root.findAllByType(ActivityIndicator)).toHaveLength(1);
    expect(queryByTestId(t, 'example-detail-edit')).toBeNull();

    pending.resolve(await respond(200, [beta, alpha]));
    await waitFor(
      () => queryByTestId(t, 'example-detail-edit') !== null,
      'the example',
    );

    const text = allText(t);
    expect(text).toContain('Alpha');
    expect(text).not.toContain('Beta');
    expect(text).toContain('a1');
    expect(text).toContain(new Date(alpha.createdAt).toLocaleString());
    expect(text).toContain(new Date(alpha.updatedAt).toLocaleString());
    expect(t.root.findAllByType(ActivityIndicator)).toHaveLength(0);
  });

  it('shows a failure message when the request fails', async () => {
    routeFetch({
      'GET /api/example': () => respond(500, { code: 'INTERNAL_ERROR' }),
    });

    const { tree: t } = await mount();
    await waitFor(
      () => allText(t).includes('Failed to load example'),
      'error state',
    );

    expect(queryByTestId(t, 'example-detail-edit')).toBeNull();
    expect(queryByTestId(t, 'example-detail-delete')).toBeNull();
  });

  it('shows a failure message when the example no longer exists', async () => {
    routeFetch({ 'GET /api/example': () => respond(200, [beta]) });

    const { tree: t } = await mount('a1');
    await waitFor(
      () => allText(t).includes('Failed to load example'),
      'missing state',
    );

    expect(queryByTestId(t, 'example-detail-edit')).toBeNull();
  });

  describe('editing', () => {
    it('starts from the current name and cancel discards the change', async () => {
      routeFetch({ 'GET /api/example': () => respond(200, [alpha]) });
      const { tree: t } = await mountLoaded();

      await press(t, 'example-detail-edit');
      expect(getByTestId(t, 'example-detail-name').props.value).toBe('Alpha');
      expect(queryByTestId(t, 'example-detail-delete')).toBeNull();

      await typeInto(t, 'example-detail-name', 'Changed');
      await press(t, 'example-detail-cancel');

      expect(queryByTestId(t, 'example-detail-name')).toBeNull();
      expect(allText(t)).toContain('Alpha');
      expect(allText(t)).not.toContain('Changed');
      expect(requestsTo('PATCH', '/api/example/a1')).toHaveLength(0);

      // Reopening the editor starts from the saved name again.
      await press(t, 'example-detail-edit');
      expect(getByTestId(t, 'example-detail-name').props.value).toBe('Alpha');
    });

    it('requires a name', async () => {
      routeFetch({ 'GET /api/example': () => respond(200, [alpha]) });
      const { tree: t } = await mountLoaded();

      await press(t, 'example-detail-edit');
      await typeInto(t, 'example-detail-name', '  ');
      await press(t, 'example-detail-save');

      expect(alertSpy).toHaveBeenCalledWith('Validation', 'Name is required');
      expect(requestsTo('PATCH', '/api/example/a1')).toHaveLength(0);
      expect(queryByTestId(t, 'example-detail-name')).not.toBeNull();
    });

    it('saves the trimmed name, updates the title and shows the new name', async () => {
      let list = [alpha];
      routeFetch({
        'GET /api/example': () => respond(200, list),
        'PATCH /api/example/a1': () => {
          list = [{ ...alpha, name: 'Renamed' }];
          return respond(200, list[0]);
        },
      });
      const { tree: t, navigation } = await mountLoaded();

      await press(t, 'example-detail-edit');
      await typeInto(t, 'example-detail-name', ' Renamed ');
      await press(t, 'example-detail-save');
      await waitFor(
        () => queryByTestId(t, 'example-detail-name') === null,
        'the editor to close',
      );

      expect(requestsTo('PATCH', '/api/example/a1')).toEqual([
        expect.objectContaining({ body: { name: 'Renamed' } }),
      ]);
      expect(navigation.setParams).toHaveBeenCalledWith({ name: 'Renamed' });
      await waitFor(() => allText(t).includes('Renamed'), 'the new name');
      expect(alertSpy).not.toHaveBeenCalled();
    });

    it('disables save and cancel while saving', async () => {
      const pending = deferred();
      routeFetch({
        'GET /api/example': () => respond(200, [alpha]),
        'PATCH /api/example/a1': () => pending.promise,
      });
      const { tree: t } = await mountLoaded();

      await press(t, 'example-detail-edit');
      await typeInto(t, 'example-detail-name', 'Renamed');
      await press(t, 'example-detail-save');
      await waitFor(() => isDisabled(t, 'example-detail-save'), 'saving');

      expect(allText(t)).toContain('Saving…');
      expect(isDisabled(t, 'example-detail-cancel')).toBe(true);

      pending.resolve(await respond(200, { ...alpha, name: 'Renamed' }));
      await waitFor(
        () => queryByTestId(t, 'example-detail-name') === null,
        'the editor to close',
      );
    });

    it('shows the API message and keeps the editor open when saving fails', async () => {
      routeFetch({
        'GET /api/example': () => respond(200, [alpha]),
        'PATCH /api/example/a1': () =>
          respond(422, { code: 'VALIDATION_ERROR', message: 'Name too long' }),
      });
      const { tree: t, navigation } = await mountLoaded();

      await press(t, 'example-detail-edit');
      await typeInto(t, 'example-detail-name', 'Renamed');
      await press(t, 'example-detail-save');
      await waitFor(() => alertSpy.mock.calls.length > 0, 'error alert');

      expect(alertSpy).toHaveBeenCalledWith('Error', 'Name too long');
      expect(getByTestId(t, 'example-detail-name').props.value).toBe(
        'Renamed',
      );
      expect(navigation.setParams).not.toHaveBeenCalled();
    });
  });

  describe('deleting', () => {
    it('asks for confirmation and does nothing on cancel', async () => {
      routeFetch({ 'GET /api/example': () => respond(200, [alpha]) });
      const { tree: t, navigation } = await mountLoaded();

      await press(t, 'example-detail-delete');

      expect(alertSpy).toHaveBeenCalledWith(
        'Delete Example',
        'Are you sure you want to delete this example?',
        [
          expect.objectContaining({ text: 'Cancel', style: 'cancel' }),
          expect.objectContaining({ text: 'Delete', style: 'destructive' }),
        ],
      );
      await pressAlertButton('Cancel');
      expect(requestsTo('DELETE', '/api/example/a1')).toHaveLength(0);
      expect(navigation.goBack).not.toHaveBeenCalled();
    });

    it('deletes after confirmation and goes back', async () => {
      routeFetch({
        'GET /api/example': () => respond(200, [alpha]),
        'DELETE /api/example/a1': () => respond(200, { id: 'a1' }),
      });
      const { tree: t, navigation } = await mountLoaded();

      await press(t, 'example-detail-delete');
      expect(requestsTo('DELETE', '/api/example/a1')).toHaveLength(0);
      await pressAlertButton('Delete');
      await waitFor(() => navigation.goBack.mock.calls.length > 0, 'go back');

      expect(requestsTo('DELETE', '/api/example/a1')).toHaveLength(1);
      expect(navigation.goBack).toHaveBeenCalledTimes(1);
    });

    it('disables edit and delete while deleting', async () => {
      const pending = deferred();
      routeFetch({
        'GET /api/example': () => respond(200, [alpha]),
        'DELETE /api/example/a1': () => pending.promise,
      });
      const { tree: t, navigation } = await mountLoaded();

      await press(t, 'example-detail-delete');
      await pressAlertButton('Delete');
      await waitFor(() => isDisabled(t, 'example-detail-delete'), 'deleting');

      expect(allText(t)).toContain('Deleting…');
      expect(isDisabled(t, 'example-detail-edit')).toBe(true);

      pending.resolve(await respond(200, { id: 'a1' }));
      await waitFor(() => navigation.goBack.mock.calls.length > 0, 'go back');
    });

    it('shows the API message and stays on the screen when deletion fails', async () => {
      routeFetch({
        'GET /api/example': () => respond(200, [alpha]),
        'DELETE /api/example/a1': () =>
          respond(403, { code: 'FORBIDDEN', message: 'Not yours' }),
      });
      const { tree: t, navigation } = await mountLoaded();

      await press(t, 'example-detail-delete');
      await pressAlertButton('Delete');
      await waitFor(() => alertSpy.mock.calls.length > 1, 'error alert');

      expect(alertSpy).toHaveBeenLastCalledWith('Error', 'Not yours');
      expect(navigation.goBack).not.toHaveBeenCalled();
      await waitFor(() => !isDisabled(t, 'example-detail-delete'), 'idle');
    });
  });
});

describe('SettingsScreen', () => {
  let auth!: ReturnType<typeof useAuth>;
  function Probe() {
    auth = useAuth();
    return null;
  }

  async function mountSignedIn() {
    await setToken('tok');
    routeFetch({ 'GET /api/auth/session': () => respond(200, session) });
    tree = await renderWithProviders(
      <>
        <Probe />
        <SettingsScreen />
      </>,
      client,
    );
    await waitFor(() => auth.isAuthenticated, 'session restore');
    return tree;
  }

  it('shows the signed-in email', async () => {
    const t = await mountSignedIn();

    expect(allText(t)).toContain('Settings');
    expect(allText(t)).toContain('cook@example.nz');
  });

  it('asks for confirmation and stays signed in on cancel', async () => {
    const t = await mountSignedIn();

    await press(t, 'settings-sign-out');

    expect(alertSpy).toHaveBeenCalledWith(
      'Sign Out',
      'Are you sure you want to sign out?',
      [
        expect.objectContaining({ text: 'Cancel', style: 'cancel' }),
        expect.objectContaining({ text: 'Sign Out', style: 'destructive' }),
      ],
    );
    await pressAlertButton('Cancel');
    expect(auth.isAuthenticated).toBe(true);
    await expect(getToken()).resolves.toBe('tok');
  });

  it('signs out after confirmation', async () => {
    const t = await mountSignedIn();

    await press(t, 'settings-sign-out');
    await pressAlertButton('Sign Out');
    await waitFor(() => !auth.isAuthenticated, 'sign out');

    expect(auth.email).toBeNull();
    expect(allText(t)).not.toContain('cook@example.nz');
    await expect(getToken()).resolves.toBeNull();
  });
});
