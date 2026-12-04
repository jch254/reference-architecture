import serverlessExpress from '@codegenie/serverless-express';
import express from 'express';
import { randomBytes } from 'crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

import { BINARY_CONTENT_TYPES } from './lambda';

const mockSsmSend = jest.fn();
const mockCreateApp = jest.fn();

// No SSM calls leave the process: the client is replaced and the command just
// records its input.
jest.mock('@aws-sdk/client-ssm', () => ({
  SSMClient: jest.fn().mockImplementation(() => ({
    send: (...args: unknown[]) => mockSsmSend(...args),
  })),
  GetParametersCommand: jest.fn().mockImplementation((input: unknown) => ({ input })),
}));

// The real factory boots the whole Nest app; the handler only needs something
// with init() and an Express instance.
jest.mock('./app.factory', () => ({
  createApp: (...args: unknown[]) => mockCreateApp(...args),
}));

type ProxyResult = {
  statusCode: number;
  headers: Record<string, string>;
  body: string;
  isBase64Encoded: boolean;
};

type Handler = (event: unknown, context: unknown) => Promise<ProxyResult>;

/** An API Gateway HTTP API (payload v2) event for a GET. */
function httpApiEvent(rawPath: string) {
  return {
    version: '2.0',
    routeKey: '$default',
    rawPath,
    rawQueryString: '',
    headers: { host: 'reference-architecture-lambda.603.nz', accept: '*/*' },
    requestContext: {
      accountId: '000000000000',
      apiId: 'test',
      domainName: 'reference-architecture-lambda.603.nz',
      http: { method: 'GET', path: rawPath, protocol: 'HTTP/1.1', sourceIp: '127.0.0.1', userAgent: 'jest' },
      requestId: 'test',
      routeKey: '$default',
      stage: '$default',
      time: new Date().toISOString(),
      timeEpoch: Date.now(),
    },
    isBase64Encoded: false,
  };
}

function decode(result: ProxyResult): Buffer {
  return Buffer.from(result.body ?? '', result.isBase64Encoded ? 'base64' : 'utf8');
}

describe('Lambda adapter binary responses', () => {
  let dir: string;
  // Random bytes are not valid UTF-8, which is what a real font or image is
  // to the adapter.
  const font = randomBytes(4096);
  const image = randomBytes(2048);
  const script = 'console.log("théme");\n';

  function handlerWith(binarySettings?: { contentTypes: string[] }): Handler {
    const app = express();
    app.use(express.static(dir));
    return serverlessExpress({ app, ...(binarySettings && { binarySettings }) }) as unknown as Handler;
  }

  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'lambda-static-'));
    writeFileSync(join(dir, 'font.woff2'), font);
    writeFileSync(join(dir, 'avatar.webp'), image);
    writeFileSync(join(dir, 'theme.js'), script);
  });

  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it('returns a woff2 font intact, as base64', async () => {
    const handler = handlerWith({ contentTypes: BINARY_CONTENT_TYPES });

    const result = await handler(httpApiEvent('/font.woff2'), {});

    expect(result.statusCode).toBe(200);
    expect(result.headers['content-type']).toBe('font/woff2');
    expect(result.isBase64Encoded).toBe(true);
    expect(decode(result).equals(font)).toBe(true);
  });

  it('still returns an image intact', async () => {
    const handler = handlerWith({ contentTypes: BINARY_CONTENT_TYPES });

    const result = await handler(httpApiEvent('/avatar.webp'), {});

    expect(result.isBase64Encoded).toBe(true);
    expect(decode(result).equals(image)).toBe(true);
  });

  it('leaves text as text', async () => {
    const handler = handlerWith({ contentTypes: BINARY_CONTENT_TYPES });

    const result = await handler(httpApiEvent('/theme.js'), {});

    expect(result.isBase64Encoded).toBe(false);
    expect(result.body).toBe(script);
  });

  // The reason BINARY_CONTENT_TYPES exists. If this starts failing, the
  // adapter's default has changed and the setting may no longer be needed.
  it('breaks a font with the adapter left at its defaults', async () => {
    const handler = handlerWith();

    const result = await handler(httpApiEvent('/font.woff2'), {});

    expect(result.isBase64Encoded).toBe(false);
    expect(decode(result).equals(font)).toBe(false);
  });
});

describe('Lambda handler cold start', () => {
  const originalEnv = process.env;
  let init: jest.Mock;

  /** A fresh copy of the module, so each test gets its own cold start. */
  function loadHandler(): Handler {
    let handler!: Handler;
    jest.isolateModules(() => {
      handler = (require('./lambda') as typeof import('./lambda')).handler as Handler;
    });
    return handler;
  }

  function ssmReturns(parameters: Array<{ Name: string; Value?: string }>): void {
    mockSsmSend.mockResolvedValue({ Parameters: parameters });
  }

  beforeEach(() => {
    process.env = { ...originalEnv };
    delete process.env.COOKIE_SECRET;
    delete process.env.RESEND_API_KEY;
    delete process.env.COOKIE_SECRET_PARAMETER_NAME;
    delete process.env.RESEND_API_KEY_PARAMETER_NAME;

    mockSsmSend.mockReset().mockResolvedValue({ Parameters: [] });
    init = jest.fn().mockResolvedValue(undefined);
    mockCreateApp.mockReset().mockImplementation(async () => {
      const app = express();
      app.get('/api/ping', (_req, res) => {
        res.json({ pong: true });
      });
      return { init, getHttpAdapter: () => ({ getInstance: () => app }) };
    });
  });

  afterEach(() => {
    process.env = originalEnv;
  });

  it('skips SSM when the secrets are already in the environment', async () => {
    process.env.COOKIE_SECRET = 'direct-cookie-secret';
    process.env.RESEND_API_KEY = 'direct-resend-key';
    process.env.COOKIE_SECRET_PARAMETER_NAME = '/app/cookie-secret';
    process.env.RESEND_API_KEY_PARAMETER_NAME = '/app/resend-api-key';

    await loadHandler()(httpApiEvent('/api/ping'), {});

    expect(mockSsmSend).not.toHaveBeenCalled();
    expect(process.env.COOKIE_SECRET).toBe('direct-cookie-secret');
    expect(process.env.RESEND_API_KEY).toBe('direct-resend-key');
  });

  it('skips SSM when no parameter names are configured', async () => {
    await loadHandler()(httpApiEvent('/api/ping'), {});

    expect(mockSsmSend).not.toHaveBeenCalled();
    expect(process.env.COOKIE_SECRET).toBeUndefined();
  });

  it('loads decrypted secrets from SSM before the app is created', async () => {
    process.env.COOKIE_SECRET_PARAMETER_NAME = '/app/cookie-secret';
    process.env.RESEND_API_KEY_PARAMETER_NAME = '/app/resend-api-key';
    // Returned out of order, to show values are matched by parameter name.
    ssmReturns([
      { Name: '/app/resend-api-key', Value: 'resend-from-ssm' },
      { Name: '/app/cookie-secret', Value: 'cookie-from-ssm' },
    ]);
    const envSeenByApp: Record<string, string | undefined> = {};
    const createApp = mockCreateApp.getMockImplementation()!;
    mockCreateApp.mockImplementation(async () => {
      envSeenByApp.COOKIE_SECRET = process.env.COOKIE_SECRET;
      envSeenByApp.RESEND_API_KEY = process.env.RESEND_API_KEY;
      return createApp();
    });

    await loadHandler()(httpApiEvent('/api/ping'), {});

    expect(mockSsmSend).toHaveBeenCalledTimes(1);
    expect(mockSsmSend.mock.calls[0][0].input).toEqual({
      Names: ['/app/cookie-secret', '/app/resend-api-key'],
      WithDecryption: true,
    });
    expect(envSeenByApp).toEqual({
      COOKIE_SECRET: 'cookie-from-ssm',
      RESEND_API_KEY: 'resend-from-ssm',
    });
  });

  it('fetches only the secrets that were not supplied directly', async () => {
    process.env.COOKIE_SECRET = 'direct-cookie-secret';
    process.env.COOKIE_SECRET_PARAMETER_NAME = '/app/cookie-secret';
    process.env.RESEND_API_KEY_PARAMETER_NAME = '/app/resend-api-key';
    ssmReturns([{ Name: '/app/resend-api-key', Value: 'resend-from-ssm' }]);

    await loadHandler()(httpApiEvent('/api/ping'), {});

    expect(mockSsmSend.mock.calls[0][0].input.Names).toEqual(['/app/resend-api-key']);
    expect(process.env.COOKIE_SECRET).toBe('direct-cookie-secret');
    expect(process.env.RESEND_API_KEY).toBe('resend-from-ssm');
  });

  it('leaves a secret unset when SSM does not return its parameter', async () => {
    process.env.COOKIE_SECRET_PARAMETER_NAME = '/app/cookie-secret';
    process.env.RESEND_API_KEY_PARAMETER_NAME = '/app/resend-api-key';
    ssmReturns([
      { Name: '/app/cookie-secret', Value: 'cookie-from-ssm' },
      { Name: '/app/resend-api-key' },
    ]);

    await loadHandler()(httpApiEvent('/api/ping'), {});

    expect(process.env.COOKIE_SECRET).toBe('cookie-from-ssm');
    expect(process.env.RESEND_API_KEY).toBeUndefined();
  });

  it('copes with an SSM response that has no Parameters', async () => {
    process.env.COOKIE_SECRET_PARAMETER_NAME = '/app/cookie-secret';
    mockSsmSend.mockResolvedValue({});

    await loadHandler()(httpApiEvent('/api/ping'), {});

    expect(process.env.COOKIE_SECRET).toBeUndefined();
    expect(mockCreateApp).toHaveBeenCalledTimes(1);
  });

  it('does not create the app when SSM fails', async () => {
    process.env.COOKIE_SECRET_PARAMETER_NAME = '/app/cookie-secret';
    mockSsmSend.mockRejectedValue(new Error('AccessDeniedException'));

    await expect(loadHandler()(httpApiEvent('/api/ping'), {})).rejects.toThrow(
      'AccessDeniedException',
    );
    expect(mockCreateApp).not.toHaveBeenCalled();
  });

  it('initialises the app and serves the event through it', async () => {
    process.env.COOKIE_SECRET = 'direct-cookie-secret';

    const result = await loadHandler()(httpApiEvent('/api/ping'), {});

    expect(init).toHaveBeenCalledTimes(1);
    expect(result.statusCode).toBe(200);
    expect(JSON.parse(result.body)).toEqual({ pong: true });
  });

  it('bootstraps once and reuses the app across invocations', async () => {
    process.env.COOKIE_SECRET_PARAMETER_NAME = '/app/cookie-secret';
    ssmReturns([{ Name: '/app/cookie-secret', Value: 'cookie-from-ssm' }]);
    const handler = loadHandler();

    const [first, second] = await Promise.all([
      handler(httpApiEvent('/api/ping'), {}),
      handler(httpApiEvent('/api/ping'), {}),
    ]);
    const third = await handler(httpApiEvent('/api/ping'), {});

    expect(first.statusCode).toBe(200);
    expect(second.statusCode).toBe(200);
    expect(third.statusCode).toBe(200);
    expect(mockSsmSend).toHaveBeenCalledTimes(1);
    expect(mockCreateApp).toHaveBeenCalledTimes(1);
    expect(init).toHaveBeenCalledTimes(1);
  });
});
