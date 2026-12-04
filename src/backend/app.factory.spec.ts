import serverlessExpress from '@codegenie/serverless-express';
import { NestExpressApplication } from '@nestjs/platform-express';
import express from 'express';
import { sep } from 'path';

import { createApp } from './app.factory';
import { config } from './common/config';

const mockDynamoSend = jest.fn();

// The app is built from the real AppModule, so stub the two things that would
// otherwise reach outside the process: the DynamoDB document client, and the
// ConfigModule reading the developer's .env file into process.env.
jest.mock('@aws-sdk/lib-dynamodb', () => ({
  ...jest.requireActual('@aws-sdk/lib-dynamodb'),
  DynamoDBDocumentClient: {
    from: jest.fn(() => ({ send: (...args: unknown[]) => mockDynamoSend(...args) })),
  },
}));

jest.mock('@nestjs/config', () => {
  const actual = jest.requireActual('@nestjs/config');
  return {
    ...actual,
    ConfigModule: {
      forRoot: (options: Record<string, unknown>) =>
        actual.ConfigModule.forRoot({ ...options, ignoreEnvFile: true }),
    },
  };
});

type ProxyResult = {
  statusCode: number;
  headers: Record<string, string>;
  body: string;
  isBase64Encoded: boolean;
};

type Handler = (event: unknown, context: unknown) => Promise<ProxyResult>;

type StaticOptions = {
  setHeaders: (res: { setHeader: jest.Mock }, filePath: string) => void;
};

/** An API Gateway HTTP API (payload v2) event, as in lambda.spec.ts. */
function httpApiEvent(
  method: string,
  rawPath: string,
  options: { query?: string; headers?: Record<string, string> } = {},
) {
  return {
    version: '2.0',
    routeKey: '$default',
    rawPath,
    rawQueryString: options.query ?? '',
    headers: { host: 'localhost', accept: '*/*', ...options.headers },
    requestContext: {
      accountId: '000000000000',
      apiId: 'test',
      domainName: 'localhost',
      http: { method, path: rawPath, protocol: 'HTTP/1.1', sourceIp: '127.0.0.1', userAgent: 'jest' },
      requestId: 'test',
      routeKey: '$default',
      stage: '$default',
      time: new Date().toISOString(),
      timeEpoch: Date.now(),
    },
    isBase64Encoded: false,
  };
}

/** Split a Content-Security-Policy header into its directives. */
function cspDirectives(result: ProxyResult): Record<string, string[]> {
  const directives: Record<string, string[]> = {};
  for (const part of result.headers['content-security-policy'].split(';')) {
    const [name, ...values] = part.trim().split(/\s+/);
    directives[name] = values;
  }
  return directives;
}

describe('createApp', () => {
  const originalConfig = { ...config, oidc: { ...config.oidc } };
  const apps: NestExpressApplication[] = [];
  let staticSpy: jest.SpyInstance;
  let sendFileSpy: jest.SpyInstance;

  /**
   * Build the app and drive it in memory through the serverless adapter, the
   * same way lambda.ts does. No port is bound.
   */
  async function buildHandler(): Promise<Handler> {
    const app = await createApp();
    apps.push(app);
    await app.init();
    return serverlessExpress({
      app: app.getHttpAdapter().getInstance(),
    }) as unknown as Handler;
  }

  beforeAll(() => {
    // Keep the test off the filesystem: static serving becomes a pass-through
    // (its options are still captured) and sendFile reports what it was asked
    // to send instead of reading it.
    staticSpy = jest
      .spyOn(express, 'static')
      .mockImplementation((() => (_req: unknown, _res: unknown, next: () => void) => next()) as never);
    sendFileSpy = jest
      .spyOn(express.response, 'sendFile')
      .mockImplementation(function (this: express.Response, path: string, options: unknown) {
        this.status(200).json({ sentFile: path, options });
      } as never);
  });

  afterEach(() => {
    Object.assign(config, originalConfig, { oidc: { ...originalConfig.oidc } });
    mockDynamoSend.mockReset();
  });

  afterAll(async () => {
    await Promise.all(apps.map((app) => app.close()));
    jest.restoreAllMocks();
  });

  describe('with the default magic-link provider', () => {
    let handler: Handler;

    beforeAll(async () => {
      handler = await buildHandler();
    });

    describe('API pipeline', () => {
      it('serves controllers under /api and wraps results in the data envelope', async () => {
        const result = await handler(httpApiEvent('GET', '/api/health'), {});

        expect(result.statusCode).toBe(200);
        expect(JSON.parse(result.body)).toEqual({ data: { status: 'ok' } });
      });

      it('serves the public runtime config without authentication', async () => {
        const result = await handler(httpApiEvent('GET', '/api/config'), {});

        expect(result.statusCode).toBe(200);
        expect(JSON.parse(result.body)).toEqual({
          data: { authProvider: 'internal_magic_link', compute: 'local', auth0: null },
        });
      });

      it('rejects a protected route without credentials using the error envelope', async () => {
        const result = await handler(
          httpApiEvent('GET', '/api/me', { headers: { 'x-request-id': 'req-from-edge' } }),
          {},
        );

        expect(result.statusCode).toBe(401);
        expect(JSON.parse(result.body)).toEqual({
          error: { code: 'UNAUTHORIZED', message: 'Unauthorized', requestId: 'req-from-edge' },
        });
        expect(result.headers['x-request-id']).toBe('req-from-edge');
        expect(mockDynamoSend).not.toHaveBeenCalled();
      });

      it('rejects an unknown bearer token after a tenant scoped lookup', async () => {
        mockDynamoSend.mockResolvedValue({ Items: [] });

        const result = await handler(
          httpApiEvent('GET', '/api/me', { headers: { authorization: 'Bearer not-a-real-token' } }),
          {},
        );

        expect(result.statusCode).toBe(401);
        expect(mockDynamoSend).toHaveBeenCalledTimes(1);
        // jest.setup.js fixes the tenant, so the lookup must use that partition.
        expect(mockDynamoSend.mock.calls[0][0].input).toMatchObject({
          TableName: 'test-table',
          ExpressionAttributeValues: { ':pk': 'TENANT#test-tenant', ':skPrefix': 'API_TOKEN#' },
        });
      });

      it('returns the error envelope for an unknown API route', async () => {
        const result = await handler(httpApiEvent('GET', '/api/does-not-exist'), {});

        expect(result.statusCode).toBe(404);
        expect(JSON.parse(result.body).error).toMatchObject({
          code: 'NOT_FOUND',
          requestId: expect.stringMatching(/^[a-f0-9]{8}$/),
        });
        expect(sendFileSpy).not.toHaveBeenCalled();
      });

      it('does not expose controllers outside the /api prefix', async () => {
        sendFileSpy.mockClear();

        const result = await handler(httpApiEvent('GET', '/health'), {});

        // Falls to the SPA rather than the health controller.
        expect(JSON.parse(result.body)).not.toHaveProperty('data');
        expect(sendFileSpy).toHaveBeenCalledTimes(1);
      });
    });

    describe('security headers and CORS', () => {
      it('sets a CSP that allows the Cloudflare beacon and nothing from Auth0', async () => {
        const result = await handler(httpApiEvent('GET', '/api/health'), {});
        const csp = cspDirectives(result);

        expect(csp['script-src']).toEqual(["'self'", 'https://static.cloudflareinsights.com']);
        expect(csp['connect-src']).toEqual(["'self'", 'https://cloudflareinsights.com']);
        expect(csp['frame-src']).toEqual(["'self'"]);
        expect(csp['default-src']).toEqual(["'self'"]);
        expect(result.headers['x-content-type-options']).toBe('nosniff');
        expect(result.headers).not.toHaveProperty('x-powered-by');
      });

      it('allows credentialed cross-origin requests from local development origins', async () => {
        const result = await handler(
          httpApiEvent('GET', '/api/health', { headers: { origin: 'http://localhost:5173' } }),
          {},
        );

        expect(result.headers['access-control-allow-origin']).toBe('http://localhost:5173');
        expect(result.headers['access-control-allow-credentials']).toBe('true');
      });
    });

    describe('magic-link deep-link page', () => {
      it('renders a page that opens the app with the token and email', async () => {
        const result = await handler(
          httpApiEvent('GET', '/auth/verify', {
            query: 'token=abc123DEF&email=user%2Btag%40example.com',
          }),
          {},
        );

        expect(result.statusCode).toBe(200);
        expect(result.headers['content-type']).toContain('text/html');
        const deepLink = 'referenceapp://auth/verify?token=abc123DEF&email=user%2Btag%40example.com';
        expect(result.body).toContain(`<a href="${deepLink.replace('&', '&amp;')}" class="btn">`);
        expect(result.body).toContain(`window.location.href=${JSON.stringify(deepLink)}`);
        expect(result.body).toContain('href="/api/auth/verify?token=abc123DEF&amp;web=1"');
        expect(result.body).toContain('<p class="token">abc123DEF</p>');
      });

      it('relaxes the CSP only as far as the inline redirect script needs', async () => {
        const result = await handler(
          httpApiEvent('GET', '/auth/verify', { query: 'token=abc123' }),
          {},
        );

        expect(result.headers['content-security-policy']).toBe(
          "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'",
        );
      });

      it('omits the email from the deep link when none is given', async () => {
        const result = await handler(
          httpApiEvent('GET', '/auth/verify', { query: 'token=abc123' }),
          {},
        );

        expect(result.body).toContain('window.location.href="referenceapp://auth/verify?token=abc123"');
        expect(result.body).not.toContain('email=');
      });

      it('does not consume the token when rendering the page', async () => {
        await handler(httpApiEvent('GET', '/auth/verify', { query: 'token=abc123' }), {});

        expect(mockDynamoSend).not.toHaveBeenCalled();
      });

      it.each([
        ['is missing', ''],
        ['is empty', 'token='],
        ['is not hex', 'token=not-hex-zz'],
        ['carries markup', 'token=%3Cscript%3Ealert(1)%3C%2Fscript%3E'],
        ['carries a quote', 'token=abc%22onload%3D%22x'],
      ])('responds 400 when the token %s', async (_label, query) => {
        const result = await handler(httpApiEvent('GET', '/auth/verify', { query }), {});

        expect(result.statusCode).toBe(400);
        expect(result.body).toBe('Invalid or missing token');
      });

      it('cannot be broken out of with a hostile email parameter', async () => {
        const hostile = '"></a><script>alert(1)</script>\'';
        const result = await handler(
          httpApiEvent('GET', '/auth/verify', {
            query: `token=abc123&email=${encodeURIComponent(hostile)}`,
          }),
          {},
        );

        expect(result.statusCode).toBe(200);
        expect(result.body).not.toContain('<script>alert(1)');
        expect(result.body).not.toContain('"></a>');
        expect(result.body).toContain(`email=${encodeURIComponent(hostile)}`);
        // Only the page's own redirect script is present.
        expect(result.body.match(/<script>/g)).toHaveLength(1);
      });

      it('only handles GET, passing other methods on to the SPA fallback', async () => {
        sendFileSpy.mockClear();

        const result = await handler(
          httpApiEvent('POST', '/auth/verify', { query: 'token=abc123' }),
          {},
        );

        expect(result.body).not.toContain('Opening app');
        expect(sendFileSpy).toHaveBeenCalledTimes(1);
      });
    });

    describe('frontend serving', () => {
      it('serves index.html, uncached, for non-API routes so the SPA can route them', async () => {
        sendFileSpy.mockClear();

        const result = await handler(httpApiEvent('GET', '/examples/42'), {});

        expect(result.statusCode).toBe(200);
        expect(sendFileSpy).toHaveBeenCalledTimes(1);
        const [path, options] = sendFileSpy.mock.calls[0];
        expect(path.endsWith(['frontend', 'dist', 'index.html'].join(sep))).toBe(true);
        expect(options).toEqual({
          cacheControl: false,
          headers: { 'Cache-Control': 'no-cache' },
        });
      });

      it('serves static files from the frontend build directory', () => {
        expect(staticSpy).toHaveBeenCalled();
        const [root] = staticSpy.mock.calls[0];

        expect(root.endsWith(['frontend', 'dist'].join(sep))).toBe(true);
      });

      it('caches content-hashed assets forever and revalidates everything else', () => {
        const [root, options] = staticSpy.mock.calls[0] as [string, StaticOptions];
        const cacheControlFor = (...segments: string[]) => {
          const res = { setHeader: jest.fn() };
          options.setHeaders(res, [root, ...segments].join(sep));
          expect(res.setHeader).toHaveBeenCalledTimes(1);
          expect(res.setHeader.mock.calls[0][0]).toBe('Cache-Control');
          return res.setHeader.mock.calls[0][1];
        };

        expect(cacheControlFor('assets', 'index-ycEsocqM.js')).toBe(
          'public, max-age=31536000, immutable',
        );
        expect(cacheControlFor('assets', 'fonts', 'inter-abc123.woff2')).toBe(
          'public, max-age=31536000, immutable',
        );
        expect(cacheControlFor('index.html')).toBe('no-cache');
        expect(cacheControlFor('favicon.ico')).toBe('no-cache');
        // A root file that merely mentions assets in its name is not hashed.
        expect(cacheControlFor('assets-manifest.json')).toBe('no-cache');
      });
    });
  });

  describe('with the OIDC provider', () => {
    function useOidc(issuer: string): void {
      config.authProvider = 'oidc';
      config.oidc = {
        issuer,
        audience: 'https://api.example.com',
        jwksUri: 'https://tenant.au.auth0.com/.well-known/jwks.json',
      };
      config.auth0SpaClientId = 'spa-client-id';
    }

    it('adds the Auth0 origin to connect-src and frame-src only', async () => {
      useOidc('https://tenant.au.auth0.com/');
      const handler = await buildHandler();

      const result = await handler(httpApiEvent('GET', '/api/health'), {});
      const csp = cspDirectives(result);

      expect(csp['connect-src']).toEqual([
        "'self'",
        'https://cloudflareinsights.com',
        'https://tenant.au.auth0.com',
      ]);
      expect(csp['frame-src']).toEqual(["'self'", 'https://tenant.au.auth0.com']);
      expect(csp['script-src']).toEqual(["'self'", 'https://static.cloudflareinsights.com']);
    });

    it('exposes the Auth0 SPA settings through /api/config', async () => {
      useOidc('https://tenant.au.auth0.com/');
      const handler = await buildHandler();

      const result = await handler(httpApiEvent('GET', '/api/config'), {});

      expect(JSON.parse(result.body).data).toEqual({
        authProvider: 'oidc',
        compute: 'local',
        auth0: {
          domain: 'tenant.au.auth0.com',
          clientId: 'spa-client-id',
          audience: 'https://api.example.com',
        },
      });
    });

    it('still builds a strict CSP when the issuer is not a valid URL', async () => {
      useOidc('not a url');
      const handler = await buildHandler();

      const result = await handler(httpApiEvent('GET', '/api/health'), {});
      const csp = cspDirectives(result);

      expect(csp['connect-src']).toEqual(["'self'", 'https://cloudflareinsights.com']);
      expect(csp['frame-src']).toEqual(["'self'"]);
    });
  });
});
