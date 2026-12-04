import { HttpException, UnauthorizedException } from '@nestjs/common';

import { config } from '../../common/config';
import { AuthPrincipal } from '../../common/context/identity.types';
import { AuthController } from './auth.controller';
import { AuthService } from './auth.service';

const GENERIC_MESSAGE = { message: 'If that email is valid, a link has been sent.' };

type MockResponse = {
  status: jest.Mock;
  json: jest.Mock;
  redirect: jest.Mock;
  cookie: jest.Mock;
  clearCookie: jest.Mock;
};

function createMockResponse(): MockResponse {
  const res = {} as MockResponse;
  res.status = jest.fn(() => res);
  res.json = jest.fn(() => res);
  res.redirect = jest.fn();
  res.cookie = jest.fn(() => res);
  res.clearCookie = jest.fn(() => res);
  return res;
}

let ipCounter = 0;

/** A fresh IP per request keeps the module-level per-email rate limiter out of the way. */
function createMockRequest(overrides: Record<string, unknown> = {}) {
  ipCounter += 1;
  return {
    ip: `10.0.0.${ipCounter}`,
    tenantSlug: 'tenant-a',
    ...overrides,
  };
}

describe('AuthController', () => {
  let controller: AuthController;
  let mockAuthService: Record<string, jest.Mock>;
  const originalConfig = { ...config };

  beforeEach(() => {
    mockAuthService = {
      requestLink: jest.fn().mockResolvedValue('raw-link-token'),
      verify: jest.fn().mockResolvedValue({
        email: 'user@example.com',
        tenantSlug: 'tenant-a',
        sessionVersion: 'sv-1',
      }),
      issueApiToken: jest.fn().mockResolvedValue('bearer-token'),
    };
    controller = new AuthController(mockAuthService as unknown as AuthService);
  });

  afterEach(() => {
    Object.assign(config, originalConfig);
    jest.restoreAllMocks();
  });

  it('returns the current principal from auth check', () => {
    const controller = new AuthController({} as never);
    const principal: AuthPrincipal = {
      provider: 'oidc',
      subject: 'auth0|user-123',
      email: 'user@example.com',
    };

    expect(controller.check(principal)).toEqual({
      authenticated: true,
      principal,
    });
  });

  describe('requestLink', () => {
    it('requests a link for the request tenant and returns the generic message', async () => {
      const req = createMockRequest({ tenantSlug: 'tenant-b' });

      await expect(
        controller.requestLink('user@example.com', req as never, undefined as never),
      ).resolves.toEqual(GENERIC_MESSAGE);
      expect(mockAuthService.requestLink).toHaveBeenCalledTimes(1);
      expect(mockAuthService.requestLink).toHaveBeenCalledWith('user@example.com', 'tenant-b');
    });

    it.each([
      ['missing', undefined],
      ['empty', ''],
      ['not a string', { $ne: '' }],
      ['without an @', 'not-an-email'],
    ])('returns the same generic message for an email that is %s, without issuing a link', async (_label, email) => {
      const req = createMockRequest();

      await expect(
        controller.requestLink(email as never, req as never, undefined as never),
      ).resolves.toEqual(GENERIC_MESSAGE);
      expect(mockAuthService.requestLink).not.toHaveBeenCalled();
    });

    it('returns the raw token and suppresses the email when the cookie secret header matches', async () => {
      const req = createMockRequest();

      await expect(
        controller.requestLink('user@example.com', req as never, config.cookieSecret),
      ).resolves.toEqual({ token: 'raw-link-token' });
      expect(mockAuthService.requestLink).toHaveBeenCalledWith('user@example.com', 'tenant-a', true);
    });

    it('never returns the token when the secret header is wrong', async () => {
      const req = createMockRequest();

      await expect(
        controller.requestLink('user@example.com', req as never, 'wrong-secret'),
      ).resolves.toEqual(GENERIC_MESSAGE);
      expect(mockAuthService.requestLink).toHaveBeenCalledWith('user@example.com', 'tenant-a');
    });

    it('rejects when the escape hatch produces no token', async () => {
      mockAuthService.requestLink.mockResolvedValue(null);
      const req = createMockRequest();

      await expect(
        controller.requestLink('user@example.com', req as never, config.cookieSecret),
      ).rejects.toThrow(UnauthorizedException);
    });

    it('propagates a service rejection such as magic-link auth being disabled', async () => {
      mockAuthService.requestLink.mockRejectedValue(
        new UnauthorizedException('Magic-link auth is disabled'),
      );
      const req = createMockRequest();

      await expect(
        controller.requestLink('user@example.com', req as never, undefined as never),
      ).rejects.toThrow('Magic-link auth is disabled');
    });

    describe('per-email rate limit', () => {
      async function request(ip: string | undefined, email: string) {
        return controller.requestLink(
          email,
          { ip, tenantSlug: 'tenant-a' } as never,
          undefined as never,
        );
      }

      it('allows three requests per ip and email, then responds 429', async () => {
        for (let i = 0; i < 3; i++) {
          await expect(request('192.0.2.1', 'limited@example.com')).resolves.toEqual(GENERIC_MESSAGE);
        }

        const rejection = await request('192.0.2.1', 'limited@example.com').catch((err) => err);

        expect(rejection).toBeInstanceOf(HttpException);
        expect((rejection as HttpException).getStatus()).toBe(429);
        expect(mockAuthService.requestLink).toHaveBeenCalledTimes(3);
      });

      it('treats differently cased and padded emails as the same address', async () => {
        await request('192.0.2.2', 'case@example.com');
        await request('192.0.2.2', 'CASE@example.com');
        await request('192.0.2.2', ' Case@Example.com ');

        await expect(request('192.0.2.2', 'case@EXAMPLE.com')).rejects.toThrow('Too Many Requests');
      });

      it('limits each ip and each email independently', async () => {
        for (let i = 0; i < 4; i++) {
          await request('192.0.2.3', 'shared@example.com').catch(() => undefined);
        }

        await expect(request('192.0.2.4', 'shared@example.com')).resolves.toEqual(GENERIC_MESSAGE);
        await expect(request('192.0.2.3', 'other@example.com')).resolves.toEqual(GENERIC_MESSAGE);
      });

      it('buckets requests with no ip together', async () => {
        for (let i = 0; i < 3; i++) {
          await request(undefined, 'no-ip@example.com');
        }

        await expect(request(undefined, 'no-ip@example.com')).rejects.toThrow('Too Many Requests');
      });

      it('allows requests again once the one minute window has passed', async () => {
        const start = 1_800_000_000_000;
        const now = jest.spyOn(Date, 'now').mockReturnValue(start);

        for (let i = 0; i < 3; i++) {
          await request('192.0.2.5', 'window@example.com');
        }
        await expect(request('192.0.2.5', 'window@example.com')).rejects.toThrow('Too Many Requests');

        now.mockReturnValue(start + 60_000);
        await expect(request('192.0.2.5', 'window@example.com')).rejects.toThrow('Too Many Requests');

        now.mockReturnValue(start + 60_001);
        await expect(request('192.0.2.5', 'window@example.com')).resolves.toEqual(GENERIC_MESSAGE);
      });
    });
  });

  describe('verify', () => {
    const expectedCookieOptions = (secure: boolean) => ({
      signed: true,
      httpOnly: true,
      secure,
      sameSite: 'lax',
      path: '/',
      maxAge: 7 * 24 * 60 * 60 * 1000,
    });

    describe('without a token', () => {
      it('responds 400 for a JSON client', async () => {
        const res = createMockResponse();

        await controller.verify('', '1', '', '', createMockRequest() as never, res as never);

        expect(res.status).toHaveBeenCalledWith(400);
        expect(res.json).toHaveBeenCalledWith({
          error: { code: 'BAD_REQUEST', message: 'Missing token' },
        });
        expect(mockAuthService.verify).not.toHaveBeenCalled();
      });

      it('redirects a browser to the error page', async () => {
        const res = createMockResponse();

        await controller.verify(undefined as never, '', '1', '', createMockRequest() as never, res as never);

        expect(res.redirect).toHaveBeenCalledWith('/?auth=error');
        expect(mockAuthService.verify).not.toHaveBeenCalled();
      });
    });

    describe('json=1 (mobile and API clients)', () => {
      it('consumes the token, sets the session cookie and returns a bearer token', async () => {
        config.baseDomain = 'example.com';
        const res = createMockResponse();
        const req = createMockRequest({ tenantSlug: 'tenant-a' });
        const before = Date.now();

        await controller.verify('abc123', '1', '', '', req as never, res as never);

        expect(mockAuthService.verify).toHaveBeenCalledWith('abc123', 'tenant-a');
        expect(mockAuthService.issueApiToken).toHaveBeenCalledWith('user@example.com', 'tenant-a');
        expect(res.json).toHaveBeenCalledWith({ data: { ok: true, token: 'bearer-token' } });
        expect(res.status).not.toHaveBeenCalled();

        expect(res.cookie).toHaveBeenCalledTimes(1);
        const [name, value, options] = res.cookie.mock.calls[0];
        expect(name).toBe('__session');
        expect(options).toEqual(expectedCookieOptions(true));
        const payload = JSON.parse(value);
        expect(payload).toEqual({
          email: 'user@example.com',
          tenantSlug: 'tenant-a',
          sessionVersion: 'sv-1',
          iat: expect.any(Number),
        });
        expect(payload.iat).toBeGreaterThanOrEqual(before);
        expect(payload.iat).toBeLessThanOrEqual(Date.now());
      });

      it('does not mark the cookie secure on localhost', async () => {
        config.baseDomain = 'localhost';
        const res = createMockResponse();

        await controller.verify('abc123', '1', '', '', createMockRequest() as never, res as never);

        expect(res.cookie.mock.calls[0][2]).toEqual(expectedCookieOptions(false));
      });

      it('responds 401 with no cookie and no bearer token when the token is invalid', async () => {
        mockAuthService.verify.mockRejectedValue(new UnauthorizedException('Invalid or expired link'));
        const res = createMockResponse();

        await controller.verify('abc123', '1', '', '', createMockRequest() as never, res as never);

        expect(res.status).toHaveBeenCalledWith(401);
        expect(res.json).toHaveBeenCalledWith({
          error: { code: 'UNAUTHORIZED', message: 'Invalid or expired token' },
        });
        expect(res.cookie).not.toHaveBeenCalled();
        expect(mockAuthService.issueApiToken).not.toHaveBeenCalled();
      });

      it('responds 401 without a success body when the bearer token cannot be issued', async () => {
        mockAuthService.issueApiToken.mockRejectedValue('not an Error instance');
        const res = createMockResponse();

        await controller.verify('abc123', '1', '', '', createMockRequest() as never, res as never);

        expect(res.status).toHaveBeenCalledWith(401);
        expect(res.json).toHaveBeenCalledTimes(1);
        expect(res.json).toHaveBeenCalledWith({
          error: { code: 'UNAUTHORIZED', message: 'Invalid or expired token' },
        });
      });

      it('takes precedence over web=1', async () => {
        const res = createMockResponse();

        await controller.verify('abc123', '1', '1', '', createMockRequest() as never, res as never);

        expect(res.json).toHaveBeenCalledWith({ data: { ok: true, token: 'bearer-token' } });
        expect(res.redirect).not.toHaveBeenCalled();
        expect(mockAuthService.verify).toHaveBeenCalledTimes(1);
      });
    });

    describe('web=1 (browser clients)', () => {
      it('consumes the token, sets the session cookie and redirects to the app', async () => {
        config.baseDomain = 'example.com';
        const res = createMockResponse();
        const req = createMockRequest({ tenantSlug: 'tenant-b' });
        mockAuthService.verify.mockResolvedValue({
          email: 'user@example.com',
          tenantSlug: 'tenant-b',
          sessionVersion: 'sv-2',
        });

        await controller.verify('abc123', '', '1', '', req as never, res as never);

        expect(mockAuthService.verify).toHaveBeenCalledWith('abc123', 'tenant-b');
        expect(res.redirect).toHaveBeenCalledWith('/?auth=success');
        const [name, value, options] = res.cookie.mock.calls[0];
        expect(name).toBe('__session');
        expect(options).toEqual(expectedCookieOptions(true));
        expect(JSON.parse(value)).toMatchObject({
          email: 'user@example.com',
          tenantSlug: 'tenant-b',
          sessionVersion: 'sv-2',
        });
        // Browsers authenticate with the cookie, so no bearer token is minted.
        expect(mockAuthService.issueApiToken).not.toHaveBeenCalled();
        expect(res.json).not.toHaveBeenCalled();
      });

      it('does not mark the cookie secure on localhost', async () => {
        config.baseDomain = 'localhost';
        const res = createMockResponse();

        await controller.verify('abc123', '', '1', '', createMockRequest() as never, res as never);

        expect(res.cookie.mock.calls[0][2]).toEqual(expectedCookieOptions(false));
      });

      it('redirects to the error page with no cookie when the token is invalid', async () => {
        mockAuthService.verify.mockRejectedValue(new UnauthorizedException('Invalid or expired link'));
        const res = createMockResponse();

        await controller.verify('abc123', '', '1', '', createMockRequest() as never, res as never);

        expect(res.redirect).toHaveBeenCalledTimes(1);
        expect(res.redirect).toHaveBeenCalledWith('/?auth=error&reason=consumed');
        expect(res.cookie).not.toHaveBeenCalled();
      });

      it('redirects to the error page when verification fails with a non-Error value', async () => {
        mockAuthService.verify.mockRejectedValue('boom');
        const res = createMockResponse();

        await controller.verify('abc123', '', '1', '', createMockRequest() as never, res as never);

        expect(res.redirect).toHaveBeenCalledWith('/?auth=error&reason=consumed');
      });
    });

    describe('browser fallback (neither json nor web)', () => {
      it('redirects to the app deep link without consuming the token', async () => {
        const res = createMockResponse();

        await controller.verify(
          'abc123',
          '',
          '',
          'user+tag@example.com',
          createMockRequest() as never,
          res as never,
        );

        expect(res.redirect).toHaveBeenCalledWith(
          302,
          'referenceapp://auth/verify?token=abc123&email=user%2Btag%40example.com',
        );
        expect(mockAuthService.verify).not.toHaveBeenCalled();
        expect(res.cookie).not.toHaveBeenCalled();
      });

      it('omits the email parameter when none was supplied and encodes the token', async () => {
        const res = createMockResponse();

        await controller.verify(
          'a b&c=d',
          undefined as never,
          undefined as never,
          undefined as never,
          createMockRequest() as never,
          res as never,
        );

        expect(res.redirect).toHaveBeenCalledWith(
          302,
          'referenceapp://auth/verify?token=a%20b%26c%3Dd',
        );
      });
    });
  });

  describe('logout', () => {
    it('clears the session cookie with the attributes it was set with', async () => {
      config.baseDomain = 'example.com';
      const res = createMockResponse();

      await controller.logout(res as never);

      expect(res.clearCookie).toHaveBeenCalledWith('__session', {
        httpOnly: true,
        secure: true,
        sameSite: 'lax',
        path: '/',
      });
      expect(res.json).toHaveBeenCalledWith({ message: 'Logged out' });
    });

    it('clears a non-secure cookie on localhost', async () => {
      config.baseDomain = 'localhost';
      const res = createMockResponse();

      await controller.logout(res as never);

      expect(res.clearCookie.mock.calls[0][1]).toMatchObject({ secure: false });
    });
  });

  describe('session', () => {
    it('returns the magic-link user for the request', async () => {
      const req = {
        user: { email: 'user@example.com', tenantSlug: 'tenant-a', extra: 'not returned' },
        principal: {
          provider: 'internal_magic_link',
          subject: 'user@example.com',
          email: 'user@example.com',
        },
      };

      await expect(controller.session(req as never)).resolves.toEqual({
        email: 'user@example.com',
        tenantSlug: 'tenant-a',
      });
    });

    it('rejects a request with no user', async () => {
      const req = {
        principal: { provider: 'internal_magic_link', subject: 'user@example.com' },
      };

      await expect(controller.session(req as never)).rejects.toThrow(UnauthorizedException);
    });

    it('rejects an OIDC principal, which has no cookie session', async () => {
      const req = {
        user: { email: 'user@example.com', tenantSlug: 'tenant-a' },
        principal: { provider: 'oidc', subject: 'auth0|user-123' },
      };

      await expect(controller.session(req as never)).rejects.toThrow(UnauthorizedException);
    });

    it('rejects a user with no principal', async () => {
      const req = { user: { email: 'user@example.com', tenantSlug: 'tenant-a' } };

      await expect(controller.session(req as never)).rejects.toThrow(UnauthorizedException);
    });
  });
});
