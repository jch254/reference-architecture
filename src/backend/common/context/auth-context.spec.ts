import { UnauthorizedException } from '@nestjs/common';

import { AuthContext } from './auth-context';
import { AuthPrincipal, RequestContext } from './identity.types';
import { requestContextStore } from './request-context.store';

function principal(overrides: Partial<AuthPrincipal> = {}): AuthPrincipal {
  return {
    provider: 'oidc',
    subject: 'auth0|user-123',
    email: 'user@example.com',
    ...overrides,
  };
}

function context(overrides: Partial<RequestContext> = {}): RequestContext {
  return { requestId: 'req-1', tenantSlug: 'tenant-a', user: null, ...overrides };
}

describe('AuthContext', () => {
  describe('getPrincipal', () => {
    it('returns null outside a request context', () => {
      expect(AuthContext.getPrincipal()).toBeNull();
    });

    it('returns null for an unauthenticated request', () => {
      requestContextStore.run(context({ principal: null }), () => {
        expect(AuthContext.getPrincipal()).toBeNull();
      });
      requestContextStore.run(context(), () => {
        expect(AuthContext.getPrincipal()).toBeNull();
      });
    });

    it('returns the principal attached to the current request', () => {
      const current = principal();

      requestContextStore.run(context({ principal: current }), () => {
        expect(AuthContext.getPrincipal()).toBe(current);
      });
    });

    it('sees a principal attached after the context was created, as the guard does', async () => {
      const store = context({ principal: null });

      await requestContextStore.run(store, async () => {
        store.principal = principal({ subject: 'auth0|late' });
        await Promise.resolve();

        expect(AuthContext.getPrincipal()?.subject).toBe('auth0|late');
      });
    });

    it('keeps concurrent requests apart', async () => {
      const resolveFor = (subject: string) =>
        requestContextStore.run(context({ principal: principal({ subject }) }), async () => {
          await new Promise((resolve) => setImmediate(resolve));
          return AuthContext.getPrincipal()?.subject;
        });

      await expect(
        Promise.all([resolveFor('auth0|user-a'), resolveFor('auth0|user-b')]),
      ).resolves.toEqual(['auth0|user-a', 'auth0|user-b']);
    });
  });

  describe('requirePrincipal', () => {
    it('returns the principal for an authenticated request', () => {
      const current = principal({ provider: 'internal_magic_link', subject: 'user@example.com' });

      requestContextStore.run(context({ principal: current }), () => {
        expect(AuthContext.requirePrincipal()).toBe(current);
      });
    });

    it('throws UnauthorizedException for an unauthenticated request', () => {
      requestContextStore.run(context({ principal: null }), () => {
        expect(() => AuthContext.requirePrincipal()).toThrow(UnauthorizedException);
      });
    });

    it('throws UnauthorizedException outside a request context', () => {
      expect(() => AuthContext.requirePrincipal()).toThrow(UnauthorizedException);
    });
  });
});
