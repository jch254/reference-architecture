/**
 * @format
 */

import AsyncStorage from '@react-native-async-storage/async-storage';
import React from 'react';
import { Alert, Linking } from 'react-native';
import ReactTestRenderer from 'react-test-renderer';
import { ApiError, api, setBaseUrl } from '../src/api/api-client';
import {
  getPendingEmail,
  getToken,
  setPendingEmail,
  setToken,
} from '../src/api/token-storage';
import { AuthProvider, useAuth } from '../src/auth/AuthContext';
import {
  calls,
  fetchMock,
  flush,
  installFetchMock,
  render,
  respond,
  unmount,
  waitFor,
  type Tree,
} from './helpers';

installFetchMock();

const getInitialURL = Linking.getInitialURL as jest.Mock;
const addEventListener = Linking.addEventListener as unknown as jest.Mock;

let auth!: ReturnType<typeof useAuth>;
function Probe() {
  auth = useAuth();
  return null;
}

let tree: Tree | null = null;

async function mount(): Promise<Tree> {
  tree = await render(
    <AuthProvider>
      <Probe />
    </AuthProvider>,
  );
  await flush();
  return tree;
}

/** Delivers a deep link as if the app were already running. */
async function openUrl(url: string) {
  const listener = addEventListener.mock.calls.at(-1)[1];
  await ReactTestRenderer.act(async () => {
    listener({ url });
  });
  await flush();
}

let alertSpy: jest.SpyInstance;
let logSpy: jest.SpyInstance;
let errorSpy: jest.SpyInstance;

beforeEach(async () => {
  fetchMock.mockReset();
  getInitialURL.mockClear();
  addEventListener.mockClear();
  await AsyncStorage.clear();
  setBaseUrl('http://api.test');
  alertSpy = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  // The deep link handler logs its progress; keep test output quiet.
  logSpy = jest.spyOn(console, 'log').mockImplementation(() => {});
  errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(async () => {
  if (tree) {
    await unmount(tree);
    tree = null;
  }
  alertSpy.mockRestore();
  logSpy.mockRestore();
  errorSpy.mockRestore();
});

describe('restoring a session on launch', () => {
  it('finishes loading signed out without a request when no token is stored', async () => {
    await mount();

    expect(auth.isLoading).toBe(false);
    expect(auth.isAuthenticated).toBe(false);
    expect(auth.email).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('stays in the loading state until the session check answers', async () => {
    await setToken('tok');
    let answer!: (res: Response) => void;
    fetchMock.mockReturnValueOnce(
      new Promise<Response>(resolve => {
        answer = resolve;
      }),
    );

    await mount();
    expect(auth.isLoading).toBe(true);
    expect(auth.isAuthenticated).toBe(false);

    answer(await respond(200, { email: 'cook@example.nz', tenantSlug: 't' }));
    await waitFor(() => !auth.isLoading, 'loading to finish');
    expect(auth.isAuthenticated).toBe(true);
  });

  it('signs in with the stored token and the session email', async () => {
    await setToken('tok');
    fetchMock.mockReturnValueOnce(
      respond(200, { email: 'cook@example.nz', tenantSlug: 't' }),
    );

    await mount();

    expect(auth.isLoading).toBe(false);
    expect(auth.isAuthenticated).toBe(true);
    expect(auth.email).toBe('cook@example.nz');
    expect(calls()).toEqual([
      {
        method: 'GET',
        url: 'http://api.test/api/auth/session',
        headers: { Authorization: 'Bearer tok' },
        body: undefined,
      },
    ]);
    await expect(getToken()).resolves.toBe('tok');
  });

  it('discards a token the server rejects and ends signed out', async () => {
    await setToken('expired');
    fetchMock.mockReturnValueOnce(respond(401, { code: 'UNAUTHORIZED' }));

    await mount();

    expect(auth.isLoading).toBe(false);
    expect(auth.isAuthenticated).toBe(false);
    expect(auth.email).toBeNull();
    await expect(getToken()).resolves.toBeNull();
  });
});

describe('requestLink', () => {
  it('remembers the email and asks the API to send a link', async () => {
    await mount();
    fetchMock.mockReturnValueOnce(respond(200, { message: 'sent' }));

    await ReactTestRenderer.act(() => auth.requestLink('cook@example.nz'));

    expect(calls()).toEqual([
      {
        method: 'POST',
        url: 'http://api.test/api/auth/request-link',
        headers: { 'Content-Type': 'application/json' },
        body: { email: 'cook@example.nz' },
      },
    ]);
    await expect(getPendingEmail()).resolves.toBe('cook@example.nz');
    expect(auth.isAuthenticated).toBe(false);
  });

  it('rejects with the API error when the link cannot be sent', async () => {
    await mount();
    fetchMock.mockReturnValueOnce(
      respond(429, { code: 'RATE_LIMITED', message: 'Slow down' }),
    );

    await expect(auth.requestLink('cook@example.nz')).rejects.toMatchObject({
      code: 'RATE_LIMITED',
      message: 'Slow down',
      status: 429,
    });
    expect(auth.isAuthenticated).toBe(false);
  });
});

describe('verifyAndSignIn', () => {
  it('exchanges the token, stores the bearer token and signs in', async () => {
    await setPendingEmail('cook@example.nz');
    await mount();
    fetchMock.mockReturnValueOnce(respond(200, { ok: true, token: 'bearer-1' }));

    await ReactTestRenderer.act(() =>
      auth.verifyAndSignIn('cook@example.nz', 'a b&c'),
    );

    expect(calls()[0]).toMatchObject({
      method: 'GET',
      url: 'http://api.test/api/auth/verify?token=a%20b%26c&json=1',
    });
    expect(auth.isAuthenticated).toBe(true);
    expect(auth.email).toBe('cook@example.nz');
    await expect(getToken()).resolves.toBe('bearer-1');
    await expect(getPendingEmail()).resolves.toBeNull();
  });

  it('stays signed out and stores nothing when the token is refused', async () => {
    await setPendingEmail('cook@example.nz');
    await mount();
    fetchMock.mockReturnValueOnce(
      respond(400, { code: 'BAD_REQUEST', message: 'Token expired' }),
    );

    let caught: unknown;
    await ReactTestRenderer.act(async () => {
      caught = await auth
        .verifyAndSignIn('cook@example.nz', 'bad')
        .catch(e => e);
    });

    expect(caught).toBeInstanceOf(ApiError);
    expect(caught).toMatchObject({ message: 'Token expired', status: 400 });
    expect(auth.isAuthenticated).toBe(false);
    expect(auth.email).toBeNull();
    await expect(getToken()).resolves.toBeNull();
    // The pending email is kept so a later deep link can still complete.
    await expect(getPendingEmail()).resolves.toBe('cook@example.nz');
  });
});

describe('signing out', () => {
  async function mountSignedIn() {
    await setToken('tok');
    fetchMock.mockReturnValueOnce(
      respond(200, { email: 'cook@example.nz', tenantSlug: 't' }),
    );
    await mount();
    expect(auth.isAuthenticated).toBe(true);
  }

  it('signOut clears the token and the signed-in state', async () => {
    await mountSignedIn();

    await ReactTestRenderer.act(() => auth.signOut());

    expect(auth.isAuthenticated).toBe(false);
    expect(auth.email).toBeNull();
    await expect(getToken()).resolves.toBeNull();
  });

  it('a 401 from any later request signs the user out', async () => {
    await mountSignedIn();
    fetchMock.mockReturnValueOnce(respond(401, { code: 'UNAUTHORIZED' }));

    await ReactTestRenderer.act(async () => {
      await api.get('/api/example').catch(() => {});
    });

    expect(auth.isAuthenticated).toBe(false);
    expect(auth.email).toBeNull();
    await expect(getToken()).resolves.toBeNull();
  });
});

describe('deep links', () => {
  it('signs in from a cold start link that carries the token and email', async () => {
    getInitialURL.mockResolvedValueOnce(
      'referenceapp://auth/verify?token=otp-1&email=cook%40example.nz',
    );
    fetchMock.mockReturnValueOnce(respond(200, { ok: true, token: 'bearer-1' }));

    await mount();
    await waitFor(() => auth.isAuthenticated, 'deep link sign in');

    expect(calls()[0].url).toBe(
      'http://api.test/api/auth/verify?token=otp-1&json=1',
    );
    expect(auth.email).toBe('cook@example.nz');
    await expect(getToken()).resolves.toBe('bearer-1');
    expect(alertSpy).not.toHaveBeenCalled();
  });

  it('uses the pending email when a link opened while running has none', async () => {
    await setPendingEmail('pending@example.nz');
    await mount();
    fetchMock.mockReturnValueOnce(respond(200, { ok: true, token: 'bearer-2' }));

    await openUrl('referenceapp://auth/verify?token=otp-2');
    await waitFor(() => auth.isAuthenticated, 'deep link sign in');

    expect(auth.email).toBe('pending@example.nz');
    await expect(getToken()).resolves.toBe('bearer-2');
    await expect(getPendingEmail()).resolves.toBeNull();
  });

  it.each([
    ['an unrelated link', 'referenceapp://example/123?token=otp'],
    ['a verify link with no token', 'referenceapp://auth/verify?email=a%40b.nz'],
    ['a verify link with no email and none pending', 'referenceapp://auth/verify?token=otp'],
  ])('ignores %s', async (_name, url) => {
    await mount();

    await openUrl(url);

    expect(fetchMock).not.toHaveBeenCalled();
    expect(auth.isAuthenticated).toBe(false);
    expect(alertSpy).not.toHaveBeenCalled();
  });

  it('tells the user when the link has expired and stays signed out', async () => {
    await mount();
    fetchMock.mockReturnValueOnce(
      respond(400, { code: 'BAD_REQUEST', message: 'Token expired' }),
    );

    await openUrl('referenceapp://auth/verify?token=old&email=cook%40example.nz');

    expect(alertSpy).toHaveBeenCalledTimes(1);
    expect(alertSpy.mock.calls[0][0]).toBe('Sign-in failed');
    expect(alertSpy.mock.calls[0][1]).toContain('request a new link');
    expect(auth.isAuthenticated).toBe(false);
    await expect(getToken()).resolves.toBeNull();
  });

  it('removes the link listener on unmount', async () => {
    await mount();
    const subscription = addEventListener.mock.results.at(-1)!.value;
    expect(addEventListener).toHaveBeenCalledWith('url', expect.any(Function));

    await unmount(tree!);
    tree = null;

    expect(subscription.remove).toHaveBeenCalledTimes(1);
  });
});

it('useAuth throws outside an AuthProvider', async () => {
  await expect(render(<Probe />)).rejects.toThrow(
    'useAuth must be used within AuthProvider',
  );
});
