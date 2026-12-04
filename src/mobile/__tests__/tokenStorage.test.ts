/**
 * @format
 */

import AsyncStorage from '@react-native-async-storage/async-storage';
import {
  clearPendingEmail,
  clearToken,
  getPendingEmail,
  getToken,
  setPendingEmail,
  setToken,
} from '../src/api/token-storage';

beforeEach(async () => {
  await AsyncStorage.clear();
});

describe('token', () => {
  it('is null until one is stored', async () => {
    await expect(getToken()).resolves.toBeNull();
  });

  it('round-trips and overwrites', async () => {
    await setToken('first');
    await expect(getToken()).resolves.toBe('first');

    await setToken('second');
    await expect(getToken()).resolves.toBe('second');
  });

  it('is removed by clearToken', async () => {
    await setToken('tok');
    await clearToken();

    await expect(getToken()).resolves.toBeNull();
  });

  it('is stored under the api_token key', async () => {
    await setToken('tok');

    await expect(AsyncStorage.getItem('api_token')).resolves.toBe('tok');
  });
});

describe('pending email', () => {
  it('is null until one is stored', async () => {
    await expect(getPendingEmail()).resolves.toBeNull();
  });

  it('round-trips and is removed by clearPendingEmail', async () => {
    await setPendingEmail('cook@example.nz');
    await expect(getPendingEmail()).resolves.toBe('cook@example.nz');

    await clearPendingEmail();
    await expect(getPendingEmail()).resolves.toBeNull();
  });
});

it('keeps the token and the pending email independent', async () => {
  await setToken('tok');
  await setPendingEmail('cook@example.nz');

  await clearPendingEmail();
  await expect(getToken()).resolves.toBe('tok');

  await setPendingEmail('cook@example.nz');
  await clearToken();
  await expect(getPendingEmail()).resolves.toBe('cook@example.nz');
});
