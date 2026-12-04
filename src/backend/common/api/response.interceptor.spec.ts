import { CallHandler, ExecutionContext } from '@nestjs/common';
import { lastValueFrom, of, throwError } from 'rxjs';

import { ApiResponseInterceptor } from './response.interceptor';

function createContext(statusCode = 200): ExecutionContext {
  return {
    switchToHttp: () => ({ getResponse: () => ({ statusCode }) }),
  } as unknown as ExecutionContext;
}

function handlerReturning<T>(value: T): CallHandler<T> {
  return { handle: () => of(value) };
}

describe('ApiResponseInterceptor', () => {
  const interceptor = new ApiResponseInterceptor<unknown>();

  it('wraps a handler result in the data envelope', async () => {
    const result = { id: 'ex-1', name: 'Example' };

    await expect(
      lastValueFrom(interceptor.intercept(createContext(), handlerReturning(result))),
    ).resolves.toEqual({ data: result });
  });

  it.each([
    ['an empty array', []],
    ['null', null],
    ['zero', 0],
    ['false', false],
    ['an empty string', ''],
  ])('wraps %s rather than treating it as no content', async (_label, value) => {
    await expect(
      lastValueFrom(interceptor.intercept(createContext(), handlerReturning(value))),
    ).resolves.toEqual({ data: value });
  });

  it('leaves a void handler result unwrapped', async () => {
    await expect(
      lastValueFrom(interceptor.intercept(createContext(), handlerReturning(undefined))),
    ).resolves.toBeUndefined();
  });

  it('leaves a 204 response unwrapped even when the handler returned a value', async () => {
    const result = { ignored: true };

    await expect(
      lastValueFrom(interceptor.intercept(createContext(204), handlerReturning(result))),
    ).resolves.toBe(result);
  });

  it('wraps other success statuses such as 201', async () => {
    await expect(
      lastValueFrom(interceptor.intercept(createContext(201), handlerReturning({ id: 'new' }))),
    ).resolves.toEqual({ data: { id: 'new' } });
  });

  it('lets handler errors pass through untouched for the exception filter', async () => {
    const failure = new Error('handler failed');
    const handler: CallHandler = { handle: () => throwError(() => failure) };

    await expect(
      lastValueFrom(interceptor.intercept(createContext(), handler)),
    ).rejects.toBe(failure);
  });
});
