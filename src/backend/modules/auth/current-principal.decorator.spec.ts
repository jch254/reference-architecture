import { ExecutionContext, UnauthorizedException } from '@nestjs/common';
import { ROUTE_ARGS_METADATA } from '@nestjs/common/constants';

import { AuthPrincipal } from '../../common/context/identity.types';
import { CurrentPrincipal } from './current-principal.decorator';

type PrincipalFactory = (data: unknown, ctx: ExecutionContext) => AuthPrincipal;

/** Pull the resolver function out of the param decorator, as Nest does at request time. */
function getFactory(): PrincipalFactory {
  class Probe {
    handler(@CurrentPrincipal() _principal: AuthPrincipal): void {}
  }

  const args = Reflect.getMetadata(ROUTE_ARGS_METADATA, Probe, 'handler') as Record<
    string,
    { factory: PrincipalFactory }
  >;
  return Object.values(args)[0].factory;
}

function contextFor(request: Record<string, unknown>): ExecutionContext {
  return {
    switchToHttp: () => ({ getRequest: () => request }),
  } as unknown as ExecutionContext;
}

describe('CurrentPrincipal', () => {
  const factory = getFactory();

  it('resolves to the principal the guard attached to the request', () => {
    const principal: AuthPrincipal = {
      provider: 'oidc',
      subject: 'auth0|user-123',
      email: 'user@example.com',
    };

    expect(factory(undefined, contextFor({ principal }))).toBe(principal);
  });

  it('throws UnauthorizedException when the request has no principal', () => {
    expect(() => factory(undefined, contextFor({}))).toThrow(UnauthorizedException);
  });

  it('does not fall back to the legacy user identity', () => {
    const request = { user: { email: 'user@example.com', tenantSlug: 'tenant-a' } };

    expect(() => factory(undefined, contextFor(request))).toThrow(UnauthorizedException);
  });
});
