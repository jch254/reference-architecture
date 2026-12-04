/**
 * @format
 */

import AsyncStorage from '@react-native-async-storage/async-storage';
import React from 'react';
import { StatusBar } from 'react-native';
import App from '../App';
import { config } from '../src/config';
import {
  allText,
  calls,
  fetchMock,
  flush,
  installFetchMock,
  queryByTestId,
  render,
  respond,
  silenceInlineComponentWarning,
  unmount,
} from './helpers';

installFetchMock();
silenceInlineComponentWarning();

beforeEach(async () => {
  fetchMock.mockReset();
  await AsyncStorage.clear();
});

test('renders sign in when there is no stored session', async () => {
  const tree = await render(<App />);
  await flush();

  expect(allText(tree)).toContain('Sign In');
  expect(allText(tree)).toContain('Send Link');
  expect(queryByTestId(tree, 'sign-in-email')).not.toBeNull();
  expect(tree.root.findByType(StatusBar).props.barStyle).toBe('dark-content');
  expect(fetchMock).not.toHaveBeenCalled();

  await unmount(tree);
});

test('sends API requests to the configured base URL', async () => {
  await AsyncStorage.setItem('api_token', 'expired');
  fetchMock.mockReturnValueOnce(respond(401, { code: 'UNAUTHORIZED' }));

  const tree = await render(<App />);
  await flush();

  expect(config.apiBaseUrl).toBe('http://localhost:3000');
  expect(calls()[0].url).toBe('http://localhost:3000/api/auth/session');
  expect(queryByTestId(tree, 'sign-in-email')).not.toBeNull();

  await unmount(tree);
});
