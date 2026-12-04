import { requestContextStore } from './request-context.store';
import { TenantMiddleware } from './tenant.middleware';
import type { TenantResolver } from './tenant.resolver';

describe('TenantResolver', () => {
  const originalEnv = process.env;

  afterEach(() => {
    process.env = originalEnv;
    jest.resetModules();
  });

  function loadResolver(options: {
    mode: 'fixed' | 'subdomain';
    appTenantId?: string;
    baseDomain?: string;
  }): TenantResolver {
    jest.resetModules();
    process.env = {
      ...originalEnv,
      DYNAMODB_TABLE: 'test-table',
      TENANT_RESOLUTION_MODE: options.mode,
      COOKIE_SECRET: 'test-cookie-secret',
      EMAIL_MODE: 'noop',
      BASE_DOMAIN: options.baseDomain ?? 'example.com',
    };
    if (options.appTenantId) {
      process.env.APP_TENANT_ID = options.appTenantId;
    } else {
      delete process.env.APP_TENANT_ID;
    }

    const {
      TenantResolver: IsolatedTenantResolver,
    } = require('./tenant.resolver') as typeof import('./tenant.resolver');

    return new IsolatedTenantResolver();
  }

  it('returns the configured fixed tenant id', () => {
    const resolver = loadResolver({
      mode: 'fixed',
      appTenantId: 'handscape-prod',
    });

    expect(resolver.resolveTenantId()).toBe('handscape-prod');
  });

  it('changes tenant scope when APP_TENANT_ID changes', () => {
    const prodResolver = loadResolver({
      mode: 'fixed',
      appTenantId: 'handscape-prod',
    });
    const testResolver = loadResolver({
      mode: 'fixed',
      appTenantId: 'handscape-test',
    });

    expect(prodResolver.resolveTenantId()).toBe('handscape-prod');
    expect(testResolver.resolveTenantId()).toBe('handscape-test');
  });

  it('ignores Host in fixed mode', () => {
    const resolver = loadResolver({
      mode: 'fixed',
      appTenantId: 'handscape-prod',
      baseDomain: 'handscape.health',
    });

    expect(
      resolver.resolveTenantId({
        hostname: 'test.handscape.health',
        headers: { host: 'test.handscape.health' },
      }),
    ).toBe('handscape-prod');
  });

  it('ignores auth headers and token claims in fixed mode', () => {
    const resolver = loadResolver({
      mode: 'fixed',
      appTenantId: 'handscape-prod',
      baseDomain: 'handscape.health',
    });

    expect(
      resolver.resolveTenantId({
        hostname: 'attacker.handscape.health',
        headers: {
          host: 'attacker.handscape.health',
          authorization: 'Bearer jwt.with.tenant_claim',
        },
      }),
    ).toBe('handscape-prod');
  });

  it('derives tenant from Host in subdomain mode', () => {
    const resolver = loadResolver({
      mode: 'subdomain',
      baseDomain: 'example.com',
    });

    expect(
      resolver.resolveTenantId({
        hostname: 'acme.example.com',
        headers: { host: 'acme.example.com' },
      }),
    ).toBe('acme');
  });

  it('derives tenant only from Host in subdomain mode', () => {
    const resolver = loadResolver({
      mode: 'subdomain',
      baseDomain: 'example.com',
    });

    expect(
      resolver.resolveTenantId({
        hostname: 'acme.example.com',
        headers: {
          host: 'acme.example.com',
          authorization: 'Bearer jwt.with.other_tenant_claim',
        },
      }),
    ).toBe('acme');
  });

  it('keeps previous subdomain fallbacks for apex and unrelated hosts', () => {
    const resolver = loadResolver({
      mode: 'subdomain',
      baseDomain: 'example.com',
    });

    expect(
      resolver.resolveTenantId({
        hostname: 'example.com',
        headers: { host: 'example.com' },
      }),
    ).toBe('default');
    expect(
      resolver.resolveTenantId({
        hostname: 'localhost',
        headers: { host: 'localhost:3000' },
      }),
    ).toBe('default');
  });

  it('falls back to the default tenant in subdomain mode when there is no request or host', () => {
    const resolver = loadResolver({
      mode: 'subdomain',
      baseDomain: 'example.com',
    });

    expect(resolver.resolveTenantId()).toBe('default');
    expect(resolver.resolveTenantId({ hostname: '', headers: {} })).toBe('default');
    expect(
      resolver.resolveTenantId({ headers: {} } as never),
    ).toBe('default');
  });

  it('uses the Host header, without its port, when hostname is unavailable', () => {
    const resolver = loadResolver({
      mode: 'subdomain',
      baseDomain: 'example.com',
    });

    expect(
      resolver.resolveTenantId({
        hostname: '',
        headers: { host: 'acme.example.com:3000' },
      }),
    ).toBe('acme');
  });

  it('uses the first value of a repeated Host header', () => {
    const resolver = loadResolver({
      mode: 'subdomain',
      baseDomain: 'example.com',
    });

    expect(
      resolver.resolveTenantId({
        hostname: '',
        headers: { host: ['acme.example.com', 'other.example.com'] },
      } as never),
    ).toBe('acme');
  });

  it('prefers hostname over a conflicting Host header', () => {
    const resolver = loadResolver({
      mode: 'subdomain',
      baseDomain: 'example.com',
    });

    expect(
      resolver.resolveTenantId({
        hostname: 'acme.example.com',
        headers: { host: 'other.example.com' },
      }),
    ).toBe('acme');
  });

  it('does not treat a lookalike domain as a tenant subdomain', () => {
    const resolver = loadResolver({
      mode: 'subdomain',
      baseDomain: 'example.com',
    });

    for (const hostname of [
      'acme.example.com.evil.test',
      'acme-example.com',
      'acmeexample.com',
      'acme.notexample.com',
    ]) {
      expect(
        resolver.resolveTenantId({ hostname, headers: { host: hostname } }),
      ).toBe('default');
    }
  });

  it('falls back to the default tenant for an empty subdomain label', () => {
    const resolver = loadResolver({
      mode: 'subdomain',
      baseDomain: 'example.com',
    });

    expect(
      resolver.resolveTenantId({
        hostname: '.example.com',
        headers: { host: '.example.com' },
      }),
    ).toBe('default');
  });
});

describe('TenantMiddleware', () => {
  it('attaches the fixed tenant id to the request and request context', () => {
    const resolver = { resolveTenantId: jest.fn(() => 'handscape-prod') };
    const middleware = new TenantMiddleware(resolver as unknown as TenantResolver);
    const req = { hostname: 'ignored.example.com' } as { tenantSlug?: string };
    const next = jest.fn();
    const store = { requestId: 'req-1', tenantSlug: '', user: null };

    requestContextStore.run(store, () => {
      middleware.use(req as never, {} as never, next);
    });

    expect(req.tenantSlug).toBe('handscape-prod');
    expect(store.tenantSlug).toBe('handscape-prod');
    expect(resolver.resolveTenantId).toHaveBeenCalledWith(req);
    expect(next).toHaveBeenCalledTimes(1);
  });

  it('still attaches the tenant to the request when no request context is active', () => {
    const resolver = { resolveTenantId: jest.fn(() => 'tenant-a') };
    const middleware = new TenantMiddleware(resolver as unknown as TenantResolver);
    const req = { hostname: 'tenant-a.example.com' } as { tenantSlug?: string };
    const next = jest.fn();

    expect(requestContextStore.getStore()).toBeUndefined();
    middleware.use(req as never, {} as never, next);

    expect(req.tenantSlug).toBe('tenant-a');
    expect(next).toHaveBeenCalledTimes(1);
  });

  it('writes each request tenant only to that request context', () => {
    const resolver = {
      resolveTenantId: jest.fn((req: { hostname: string }) => req.hostname.split('.')[0]),
    };
    const middleware = new TenantMiddleware(resolver as unknown as TenantResolver);
    const storeA = { requestId: 'req-a', tenantSlug: '', user: null };
    const storeB = { requestId: 'req-b', tenantSlug: '', user: null };

    requestContextStore.run(storeA, () => {
      middleware.use({ hostname: 'tenant-a.example.com' } as never, {} as never, jest.fn());
    });
    requestContextStore.run(storeB, () => {
      middleware.use({ hostname: 'tenant-b.example.com' } as never, {} as never, jest.fn());
    });

    expect(storeA.tenantSlug).toBe('tenant-a');
    expect(storeB.tenantSlug).toBe('tenant-b');
  });
});
