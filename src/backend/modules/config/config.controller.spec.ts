import { config } from '../../common/config';
import { ConfigController } from './config.controller';

describe('ConfigController', () => {
  const controller = new ConfigController();
  const originalConfig = { ...config, oidc: { ...config.oidc } };

  function setOidc(overrides: {
    issuer?: string;
    audience?: string;
    clientId?: string;
  } = {}): void {
    config.authProvider = 'oidc';
    config.oidc = {
      issuer: overrides.issuer ?? 'https://tenant.au.auth0.com/',
      audience: overrides.audience ?? 'https://api.example.com',
      jwksUri: 'https://tenant.au.auth0.com/.well-known/jwks.json',
    };
    config.auth0SpaClientId = overrides.clientId ?? 'spa-client-id';
  }

  afterEach(() => {
    Object.assign(config, originalConfig, { oidc: { ...originalConfig.oidc } });
  });

  it('reports the magic-link provider with no Auth0 settings', () => {
    config.authProvider = 'internal_magic_link';
    config.compute = 'local';

    expect(controller.getConfig()).toEqual({
      authProvider: 'internal_magic_link',
      compute: 'local',
      auth0: null,
    });
  });

  it('does not expose Auth0 settings left in the environment when OIDC is not the provider', () => {
    setOidc();
    config.authProvider = 'internal_magic_link';

    expect(controller.getConfig().auth0).toBeNull();

    config.authProvider = 'none';

    expect(controller.getConfig()).toMatchObject({ authProvider: 'none', auth0: null });
  });

  it('returns the public Auth0 SPA settings for an OIDC deployment', () => {
    setOidc();
    config.compute = 'lambda';

    expect(controller.getConfig()).toEqual({
      authProvider: 'oidc',
      compute: 'lambda',
      auth0: {
        domain: 'tenant.au.auth0.com',
        clientId: 'spa-client-id',
        audience: 'https://api.example.com',
      },
    });
  });

  it('keeps a non-default port in the Auth0 domain', () => {
    setOidc({ issuer: 'https://idp.example.com:8443/tenant/' });

    expect(controller.getConfig().auth0?.domain).toBe('idp.example.com:8443');
  });

  it.each([
    ['the SPA client id', { clientId: '' }],
    ['the audience', { audience: '' }],
    ['the issuer', { issuer: '' }],
  ])('returns no Auth0 settings when %s is missing', (_label, overrides) => {
    setOidc();
    Object.assign(config.oidc, {
      ...('issuer' in overrides && { issuer: overrides.issuer }),
      ...('audience' in overrides && { audience: overrides.audience }),
    });
    if ('clientId' in overrides) config.auth0SpaClientId = overrides.clientId as string;

    expect(controller.getConfig()).toMatchObject({ authProvider: 'oidc', auth0: null });
  });

  it('returns no Auth0 settings when the issuer is not a URL', () => {
    setOidc({ issuer: 'not a url' });

    expect(controller.getConfig().auth0).toBeNull();
  });

  it('never includes secrets or internal settings', () => {
    setOidc();

    const body = controller.getConfig();

    expect(Object.keys(body).sort()).toEqual(['auth0', 'authProvider', 'compute']);
    expect(Object.keys(body.auth0!).sort()).toEqual(['audience', 'clientId', 'domain']);
    const serialised = JSON.stringify(body);
    expect(serialised).not.toContain(config.cookieSecret);
    expect(serialised).not.toContain(config.dynamoDbTable);
    expect(serialised).not.toContain('jwks');
  });
});
