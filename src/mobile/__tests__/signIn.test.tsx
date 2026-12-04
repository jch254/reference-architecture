/**
 * @format
 */

import AsyncStorage from '@react-native-async-storage/async-storage';
import React from 'react';
import { Alert } from 'react-native';
import { setBaseUrl } from '../src/api/api-client';
import { getPendingEmail, getToken } from '../src/api/token-storage';
import { useAuth } from '../src/auth/AuthContext';
import SignInScreen from '../src/screens/SignInScreen';
import VerifyScreen from '../src/screens/VerifyScreen';
import {
  allText,
  calls,
  fetchMock,
  getByTestId,
  installFetchMock,
  isDisabled,
  press,
  renderWithProviders,
  respond,
  screenProps,
  typeInto,
  unmount,
  waitFor,
  type Tree,
} from './helpers';

installFetchMock();

type SignInProps = React.ComponentProps<typeof SignInScreen>;
type VerifyProps = React.ComponentProps<typeof VerifyScreen>;

let alertSpy: jest.SpyInstance;
let tree: Tree | null = null;

/** Holds a request open so the in-flight state can be inspected. */
function deferred() {
  let resolve!: (res: Response) => void;
  const promise = new Promise<Response>(r => {
    resolve = r;
  });
  return { promise, resolve };
}

beforeEach(async () => {
  fetchMock.mockReset();
  await AsyncStorage.clear();
  setBaseUrl('http://api.test');
  alertSpy = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
});

afterEach(async () => {
  if (tree) {
    await unmount(tree);
    tree = null;
  }
  alertSpy.mockRestore();
});

describe('SignInScreen', () => {
  async function mount() {
    const { navigation, props } = screenProps<SignInProps>();
    tree = await renderWithProviders(<SignInScreen {...props} />);
    return { tree, navigation };
  }

  it('renders an email field set up for typing an address', async () => {
    const { tree: t } = await mount();

    expect(allText(t)).toContain('Sign In');
    expect(allText(t)).toContain('Send Link');
    const input = getByTestId(t, 'sign-in-email');
    expect(input.props.keyboardType).toBe('email-address');
    expect(input.props.autoCapitalize).toBe('none');
    expect(input.props.value).toBe('');
  });

  it('rejects an address with no @ without calling the API', async () => {
    const { tree: t, navigation } = await mount();

    await typeInto(t, 'sign-in-email', 'not-an-email');
    await press(t, 'sign-in-submit');

    expect(alertSpy).toHaveBeenCalledWith('Invalid email');
    expect(fetchMock).not.toHaveBeenCalled();
    expect(navigation.navigate).not.toHaveBeenCalled();
  });

  it('requests a link for the trimmed, lower-cased email then moves to Verify', async () => {
    const { tree: t, navigation } = await mount();
    fetchMock.mockReturnValueOnce(respond(200, { message: 'sent' }));

    await typeInto(t, 'sign-in-email', '  Cook@Example.NZ ');
    await press(t, 'sign-in-submit');
    await waitFor(
      () => navigation.navigate.mock.calls.length > 0,
      'navigation to Verify',
    );

    expect(calls()).toEqual([
      {
        method: 'POST',
        url: 'http://api.test/api/auth/request-link',
        headers: { 'Content-Type': 'application/json' },
        body: { email: 'cook@example.nz' },
      },
    ]);
    expect(navigation.navigate).toHaveBeenCalledWith('Verify', {
      email: 'cook@example.nz',
    });
    await expect(getPendingEmail()).resolves.toBe('cook@example.nz');
    expect(alertSpy).not.toHaveBeenCalled();
  });

  it('disables the button and shows progress while the request is in flight', async () => {
    const { tree: t, navigation } = await mount();
    const pending = deferred();
    fetchMock.mockReturnValueOnce(pending.promise);

    await typeInto(t, 'sign-in-email', 'cook@example.nz');
    await press(t, 'sign-in-submit');
    await waitFor(() => isDisabled(t, 'sign-in-submit'), 'sending state');
    expect(allText(t)).toContain('Sending…');

    pending.resolve(await respond(200, { message: 'sent' }));
    await waitFor(() => !isDisabled(t, 'sign-in-submit'), 'idle state');
    expect(allText(t)).toContain('Send Link');
    expect(navigation.navigate).toHaveBeenCalledTimes(1);
  });

  it('shows the API message and stays put when the request fails', async () => {
    const { tree: t, navigation } = await mount();
    fetchMock.mockReturnValueOnce(
      respond(429, { code: 'RATE_LIMITED', message: 'Too many requests' }),
    );

    await typeInto(t, 'sign-in-email', 'cook@example.nz');
    await press(t, 'sign-in-submit');
    await waitFor(() => alertSpy.mock.calls.length > 0, 'error alert');

    expect(alertSpy).toHaveBeenCalledWith('Error', 'Too many requests');
    expect(navigation.navigate).not.toHaveBeenCalled();
    expect(isDisabled(t, 'sign-in-submit')).toBe(false);
  });

  it('reports a network failure', async () => {
    const { tree: t } = await mount();
    fetchMock.mockRejectedValueOnce(new TypeError('offline'));

    await typeInto(t, 'sign-in-email', 'cook@example.nz');
    await press(t, 'sign-in-submit');
    await waitFor(() => alertSpy.mock.calls.length > 0, 'error alert');

    expect(alertSpy).toHaveBeenCalledWith('Error', 'Network request failed');
  });
});

describe('VerifyScreen', () => {
  let auth!: ReturnType<typeof useAuth>;
  function Probe() {
    auth = useAuth();
    return null;
  }

  async function mount() {
    const { props } = screenProps<VerifyProps>({ email: 'cook@example.nz' });
    tree = await renderWithProviders(
      <>
        <Probe />
        <VerifyScreen {...props} />
      </>,
    );
    return tree;
  }

  it('says where the link was sent', async () => {
    const t = await mount();

    expect(allText(t)).toContain('Check Your Email');
    expect(allText(t)).toContain('A sign-in link was sent to cook@example.nz.');
  });

  it('asks for a token when the field is blank', async () => {
    const t = await mount();

    await typeInto(t, 'verify-token', '   ');
    await press(t, 'verify-submit');

    expect(alertSpy).toHaveBeenCalledWith(
      'Enter the token from your email link',
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('verifies the trimmed token and signs the user in', async () => {
    const t = await mount();
    fetchMock.mockReturnValueOnce(respond(200, { ok: true, token: 'bearer-1' }));

    await typeInto(t, 'verify-token', ' otp-123 ');
    await press(t, 'verify-submit');
    await waitFor(() => auth.isAuthenticated, 'sign in');

    expect(calls()[0].url).toBe(
      'http://api.test/api/auth/verify?token=otp-123&json=1',
    );
    expect(auth.email).toBe('cook@example.nz');
    await expect(getToken()).resolves.toBe('bearer-1');
    expect(alertSpy).not.toHaveBeenCalled();
  });

  it('disables the button while verifying', async () => {
    const t = await mount();
    const pending = deferred();
    fetchMock.mockReturnValueOnce(pending.promise);

    await typeInto(t, 'verify-token', 'otp-123');
    await press(t, 'verify-submit');
    await waitFor(() => isDisabled(t, 'verify-submit'), 'verifying state');
    expect(allText(t)).toContain('Verifying…');

    pending.resolve(
      await respond(400, { code: 'BAD_REQUEST', message: 'Token expired' }),
    );
    await waitFor(() => !isDisabled(t, 'verify-submit'), 'idle state');
    expect(allText(t)).toContain('Verify');
  });

  it('shows the API message and stays signed out when the token is refused', async () => {
    const t = await mount();
    fetchMock.mockReturnValueOnce(
      respond(400, { code: 'BAD_REQUEST', message: 'Token expired' }),
    );

    await typeInto(t, 'verify-token', 'old');
    await press(t, 'verify-submit');
    await waitFor(() => alertSpy.mock.calls.length > 0, 'error alert');

    expect(alertSpy).toHaveBeenCalledWith('Error', 'Token expired');
    expect(auth.isAuthenticated).toBe(false);
    await expect(getToken()).resolves.toBeNull();
  });
});
