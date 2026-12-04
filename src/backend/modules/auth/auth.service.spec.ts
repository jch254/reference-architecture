import { UnauthorizedException } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { createHash, randomBytes } from 'crypto';

import { config } from '../../common/config';
import { DynamoDbService } from '../../common/dynamodb/dynamodb.service';
import { AuthService } from './auth.service';

const mockResendSend = jest.fn();
const mockResendConstructor = jest.fn();

// The real Resend client would call the Resend HTTP API.
jest.mock('resend', () => ({
  Resend: jest.fn().mockImplementation((apiKey: string) => {
    mockResendConstructor(apiKey);
    return { emails: { send: (...args: unknown[]) => mockResendSend(...args) } };
  }),
}));

function hashToken(raw: string): string {
  return createHash('sha256').update(raw).digest('hex');
}

describe('AuthService — token isolation', () => {
  let service: AuthService;
  let mockDb: Record<string, jest.Mock>;
  let storedItems: Record<string, unknown>[];

  beforeEach(async () => {
    storedItems = [];

    mockDb = {
      getItem: jest.fn(),
      putItem: jest.fn().mockImplementation((_table: string, item: Record<string, unknown>) => {
        storedItems.push(item);
      }),
      updateItem: jest.fn(),
      query: jest.fn().mockResolvedValue([]),
      deleteItem: jest.fn(),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        AuthService,
        { provide: DynamoDbService, useValue: mockDb },
      ],
    }).compile();

    service = module.get<AuthService>(AuthService);
  });

  describe('issueApiToken', () => {
    it('should reject when no admin exists (no auto-creation)', async () => {
      mockDb.getItem.mockResolvedValue(null); // no admin

      await expect(service.issueApiToken('admin@tenant-a.com', 'tenant-a')).rejects.toThrow('No admin record found');

      // No putItem calls — no admin creation, no token creation
      expect(mockDb.putItem).not.toHaveBeenCalled();
    });

    it('should issue a token for any user when admin exists', async () => {
      mockDb.getItem.mockResolvedValue({
        PK: 'TENANT#tenant-a',
        SK: 'TENANT_ADMIN',
        email: 'admin@tenant-a.com',
        tenantSlug: 'tenant-a',
      });

      const token = await service.issueApiToken('other-user@example.com', 'tenant-a');

      expect(token).toBeTruthy();
      expect(typeof token).toBe('string');
      expect(token!.length).toBe(64);
      expect(mockDb.putItem).toHaveBeenCalledTimes(1);
      expect(storedItems[0].entityType).toBe('API_TOKEN');
      expect(storedItems[0].email).toBe('other-user@example.com');
    });

    it('should issue a token for an existing admin with matching email', async () => {
      mockDb.getItem.mockResolvedValue({
        PK: 'TENANT#tenant-a',
        SK: 'TENANT_ADMIN',
        email: 'admin@tenant-a.com',
        tenantSlug: 'tenant-a',
      });

      const token = await service.issueApiToken('admin@tenant-a.com', 'tenant-a');

      expect(token).toBeTruthy();
      expect(typeof token).toBe('string');
      expect(token!.length).toBe(64); // 32 bytes hex

      // Only API token created, no admin creation
      expect(mockDb.putItem).toHaveBeenCalledTimes(1);
      expect(storedItems[0].entityType).toBe('API_TOKEN');
      expect(storedItems[0].PK).toBe('TENANT#tenant-a');
      expect(storedItems[0].email).toBe('admin@tenant-a.com');
      expect(storedItems[0].tokenHash).toBe(hashToken(token!));
    });

    it('should normalise email to lowercase', async () => {
      mockDb.getItem.mockResolvedValue({
        PK: 'TENANT#tenant-a',
        SK: 'TENANT_ADMIN',
        email: 'admin@tenant-a.com',
        tenantSlug: 'tenant-a',
      });

      const token = await service.issueApiToken('Admin@Tenant-A.com', 'tenant-a');

      expect(token).toBeTruthy();
      expect(storedItems[0].email).toBe('admin@tenant-a.com');
    });
  });

  describe('validateApiToken — cross-session isolation', () => {
    const tenantAEmail = 'admin@tenant-a.com';

    it('should validate a token for the correct tenant', async () => {
      const rawToken = randomBytes(32).toString('hex');
      const tokenHash = hashToken(rawToken);

      mockDb.query.mockResolvedValue([
        {
          PK: 'TENANT#tenant-a',
          SK: 'API_TOKEN#abc123',
          tokenHash,
          email: tenantAEmail,
          tenantSlug: 'tenant-a',
          expiresAt: new Date(Date.now() + 86400000).toISOString(),
        },
      ]);
      mockDb.getItem.mockResolvedValue({
        PK: 'TENANT#tenant-a',
        SK: 'TENANT_ADMIN',
        email: tenantAEmail,
        tenantSlug: 'tenant-a',
      });

      const result = await service.validateApiToken(rawToken, 'tenant-a');

      expect(result).toEqual({ email: tenantAEmail, tenantSlug: 'tenant-a' });
    });

    it('should reject a valid token when used against a different tenant', async () => {
      const rawToken = randomBytes(32).toString('hex');

      // tenant-b has no API_TOKEN records
      mockDb.query.mockResolvedValue([]);

      const result = await service.validateApiToken(rawToken, 'tenant-b');

      expect(result).toBeNull();
    });

    it('should reject a token whose record has a mismatched tenantSlug', async () => {
      const rawToken = randomBytes(32).toString('hex');
      const tokenHash = hashToken(rawToken);

      // Simulates a record somehow scoped to tenant-a being queried via tenant-b
      mockDb.query.mockResolvedValue([
        {
          PK: 'TENANT#tenant-b',
          SK: 'API_TOKEN#abc123',
          tokenHash,
          email: tenantAEmail,
          tenantSlug: 'tenant-a', // mismatch!
          expiresAt: new Date(Date.now() + 86400000).toISOString(),
        },
      ]);

      const result = await service.validateApiToken(rawToken, 'tenant-b');

      expect(result).toBeNull();
    });

    it('should reject an expired token', async () => {
      const rawToken = randomBytes(32).toString('hex');
      const tokenHash = hashToken(rawToken);

      mockDb.query.mockResolvedValue([
        {
          PK: 'TENANT#tenant-a',
          SK: 'API_TOKEN#abc123',
          tokenHash,
          email: tenantAEmail,
          tenantSlug: 'tenant-a',
          expiresAt: new Date(Date.now() - 1000).toISOString(), // expired
        },
      ]);

      const result = await service.validateApiToken(rawToken, 'tenant-a');

      expect(result).toBeNull();
    });

    it('should not match a token with a different hash', async () => {
      const rawToken = randomBytes(32).toString('hex');
      const differentToken = randomBytes(32).toString('hex');

      mockDb.query.mockResolvedValue([
        {
          PK: 'TENANT#tenant-a',
          SK: 'API_TOKEN#abc123',
          tokenHash: hashToken(differentToken), // different hash
          email: tenantAEmail,
          tenantSlug: 'tenant-a',
          expiresAt: new Date(Date.now() + 86400000).toISOString(),
        },
      ]);

      const result = await service.validateApiToken(rawToken, 'tenant-a');

      expect(result).toBeNull();
    });
  });

  describe('multi-tenant token isolation', () => {
    it('tokens issued for tenant-a and tenant-b should be fully isolated', async () => {
      // --- Issue token for tenant-a ---
      mockDb.getItem.mockResolvedValueOnce({
        PK: 'TENANT#tenant-a',
        SK: 'TENANT_ADMIN',
        email: 'admin@a.com',
        tenantSlug: 'tenant-a',
      });
      const tokenA = await service.issueApiToken('admin@a.com', 'tenant-a');
      expect(tokenA).toBeTruthy();

      // --- Issue token for tenant-b ---
      mockDb.getItem.mockResolvedValueOnce({
        PK: 'TENANT#tenant-b',
        SK: 'TENANT_ADMIN',
        email: 'admin@b.com',
        tenantSlug: 'tenant-b',
      });
      const tokenB = await service.issueApiToken('admin@b.com', 'tenant-b');
      expect(tokenB).toBeTruthy();

      // Tokens must be different
      expect(tokenA).not.toBe(tokenB);

      // --- Validate tokenA against tenant-a: should succeed ---
      const tokenAItem = storedItems.find(
        (i) => i.entityType === 'API_TOKEN' && i.tenantSlug === 'tenant-a',
      )!;
      mockDb.query.mockResolvedValueOnce([tokenAItem]);
      mockDb.getItem.mockResolvedValueOnce({
        PK: 'TENANT#tenant-a',
        SK: 'TENANT_ADMIN',
        email: 'admin@a.com',
        tenantSlug: 'tenant-a',
      });

      const resultA = await service.validateApiToken(tokenA!, 'tenant-a');
      expect(resultA).toEqual({ email: 'admin@a.com', tenantSlug: 'tenant-a' });

      // --- Validate tokenA against tenant-b: should fail (no matching records) ---
      mockDb.query.mockResolvedValueOnce([]); // tenant-b has no matching token

      const resultACrossB = await service.validateApiToken(tokenA!, 'tenant-b');
      expect(resultACrossB).toBeNull();

      // --- Validate tokenB against tenant-b: should succeed ---
      const tokenBItem = storedItems.find(
        (i) => i.entityType === 'API_TOKEN' && i.tenantSlug === 'tenant-b',
      )!;
      mockDb.query.mockResolvedValueOnce([tokenBItem]);
      mockDb.getItem.mockResolvedValueOnce({
        PK: 'TENANT#tenant-b',
        SK: 'TENANT_ADMIN',
        email: 'admin@b.com',
        tenantSlug: 'tenant-b',
      });

      const resultB = await service.validateApiToken(tokenB!, 'tenant-b');
      expect(resultB).toEqual({ email: 'admin@b.com', tenantSlug: 'tenant-b' });

      // --- Validate tokenB against tenant-a: should fail ---
      mockDb.query.mockResolvedValueOnce([]); // tenant-a has no matching token

      const resultBCrossA = await service.validateApiToken(tokenB!, 'tenant-a');
      expect(resultBCrossA).toBeNull();
    });

    it('multiple tokens for the same tenant should each validate independently', async () => {
      mockDb.getItem.mockResolvedValue({
        PK: 'TENANT#tenant-a',
        SK: 'TENANT_ADMIN',
        email: 'admin@a.com',
        tenantSlug: 'tenant-a',
      });

      const token1 = await service.issueApiToken('admin@a.com', 'tenant-a');
      const token2 = await service.issueApiToken('admin@a.com', 'tenant-a');

      expect(token1).toBeTruthy();
      expect(token2).toBeTruthy();
      expect(token1).not.toBe(token2);

      // Each token has its own unique hash
      const token1Item = storedItems[0];
      const token2Item = storedItems[1];
      expect(token1Item.tokenHash).not.toBe(token2Item.tokenHash);

      // Validate token1
      mockDb.query.mockResolvedValueOnce([token1Item]);
      const result1 = await service.validateApiToken(token1!, 'tenant-a');
      expect(result1).toEqual({ email: 'admin@a.com', tenantSlug: 'tenant-a' });

      // Validate token2
      mockDb.query.mockResolvedValueOnce([token2Item]);
      const result2 = await service.validateApiToken(token2!, 'tenant-a');
      expect(result2).toEqual({ email: 'admin@a.com', tenantSlug: 'tenant-a' });
    });
  });
});


describe('AuthService magic-link flow', () => {
  let service: AuthService;
  let mockDb: Record<string, jest.Mock>;
  let storedItems: Record<string, unknown>[];
  const originalConfig = { ...config };

  const adminRecord = (tenantSlug: string, sessionVersion = 'v1') => ({
    PK: `TENANT#${tenantSlug}`,
    SK: 'TENANT_ADMIN',
    entityType: 'TENANT_ADMIN',
    email: `admin@${tenantSlug}.com`,
    tenantSlug,
    sessionVersion,
  });

  const authTokenRecord = (
    rawToken: string,
    overrides: Record<string, unknown> = {},
  ) => ({
    PK: 'TENANT#tenant-a',
    SK: 'AUTH_TOKEN#user@example.com',
    entityType: 'AUTH_TOKEN',
    tokenHash: hashToken(rawToken),
    email: 'user@example.com',
    tenantSlug: 'tenant-a',
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
    ...overrides,
  });

  beforeEach(async () => {
    storedItems = [];
    mockResendSend.mockReset().mockResolvedValue({ data: { id: 'email-1' }, error: null });
    mockResendConstructor.mockReset();

    mockDb = {
      getItem: jest.fn().mockResolvedValue(null),
      putItem: jest.fn().mockImplementation((_table: string, item: Record<string, unknown>) => {
        storedItems.push(item);
      }),
      updateItem: jest.fn(),
      query: jest.fn().mockResolvedValue([]),
      deleteItem: jest.fn(),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        AuthService,
        { provide: DynamoDbService, useValue: mockDb },
      ],
    }).compile();

    service = module.get<AuthService>(AuthService);
  });

  afterEach(() => {
    Object.assign(config, originalConfig);
  });

  describe('toMagicLinkPrincipal', () => {
    it('normalises the email and uses it as the subject', () => {
      expect(service.toMagicLinkPrincipal('  Admin@Tenant-A.com ')).toEqual({
        provider: 'internal_magic_link',
        subject: 'admin@tenant-a.com',
        email: 'admin@tenant-a.com',
      });
    });
  });

  describe('requestLink', () => {
    it('bootstraps the tenant admin from the first requester and stores a hashed token', async () => {
      const before = Date.now();

      const token = await service.requestLink('  First@Example.com ', 'tenant-a');

      expect(token).toMatch(/^[a-f0-9]{64}$/);
      expect(mockDb.getItem).toHaveBeenCalledWith('test-table', {
        PK: 'TENANT#tenant-a',
        SK: 'TENANT_ADMIN',
      });
      expect(storedItems).toHaveLength(2);

      const [admin, authToken] = storedItems;
      expect(admin).toMatchObject({
        PK: 'TENANT#tenant-a',
        SK: 'TENANT_ADMIN',
        entityType: 'TENANT_ADMIN',
        email: 'first@example.com',
        tenantSlug: 'tenant-a',
      });
      expect(admin.sessionVersion).toMatch(/^[a-f0-9]{32}$/);

      expect(authToken).toMatchObject({
        PK: 'TENANT#tenant-a',
        SK: 'AUTH_TOKEN#first@example.com',
        entityType: 'AUTH_TOKEN',
        email: 'first@example.com',
        tenantSlug: 'tenant-a',
        tokenHash: hashToken(token!),
      });
      // The raw token is never persisted, only its hash.
      expect(JSON.stringify(storedItems)).not.toContain(token);

      const expiresAt = new Date(authToken.expiresAt as string).getTime();
      const expiryMs = config.authTokenExpiryMinutes * 60 * 1000;
      expect(expiresAt).toBeGreaterThanOrEqual(before + expiryMs);
      expect(expiresAt).toBeLessThanOrEqual(Date.now() + expiryMs);
      expect(authToken.ttl).toBe(Math.floor(expiresAt / 1000) + 300);
    });

    it('does not replace an existing tenant admin', async () => {
      mockDb.getItem.mockResolvedValue(adminRecord('tenant-a'));

      await service.requestLink('someone-else@example.com', 'tenant-a');

      expect(storedItems).toHaveLength(1);
      expect(storedItems[0].entityType).toBe('AUTH_TOKEN');
      expect(storedItems[0].email).toBe('someone-else@example.com');
    });

    it('scopes the admin lookup and the token to the requested tenant', async () => {
      mockDb.getItem.mockImplementation((_table: string, key: { PK: string }) =>
        key.PK === 'TENANT#tenant-a' ? adminRecord('tenant-a') : null,
      );

      await service.requestLink('user@example.com', 'tenant-b');

      // tenant-a having an admin must not stop tenant-b bootstrapping its own.
      expect(storedItems.map((item) => [item.PK, item.entityType])).toEqual([
        ['TENANT#tenant-b', 'TENANT_ADMIN'],
        ['TENANT#tenant-b', 'AUTH_TOKEN'],
      ]);
    });

    it('rejects and writes nothing when magic-link auth is not the active provider', async () => {
      config.authProvider = 'oidc';

      await expect(service.requestLink('user@example.com', 'tenant-a')).rejects.toThrow(
        new UnauthorizedException('Magic-link auth is disabled'),
      );
      expect(mockDb.getItem).not.toHaveBeenCalled();
      expect(mockDb.putItem).not.toHaveBeenCalled();
    });

    it('sends no email in noop mode', async () => {
      config.emailMode = 'noop';

      await service.requestLink('user@example.com', 'tenant-a');

      expect(mockResendConstructor).not.toHaveBeenCalled();
      expect(mockResendSend).not.toHaveBeenCalled();
    });

    it('emails the web link to the requester in live mode', async () => {
      config.emailMode = 'live';
      config.resendApiKey = 're_test_key';
      config.resendFromEmail = 'login@example.com';
      config.baseDomain = 'example.com';
      config.tenantResolutionMode = 'subdomain';

      const token = await service.requestLink('User+tag@Example.com', 'tenant-a');

      expect(mockResendConstructor).toHaveBeenCalledWith('re_test_key');
      expect(mockResendSend).toHaveBeenCalledTimes(1);
      const message = mockResendSend.mock.calls[0][0];
      expect(message.from).toBe('login@example.com');
      expect(message.to).toBe('user+tag@example.com');
      expect(message.subject).toBe('Your sign-in link');
      expect(message.html).toContain(
        `https://tenant-a.example.com/auth/verify?token=${token}&email=user%2Btag%40example.com&source=email`,
      );
      expect(message.html).toContain('expires in 15 minutes');
    });

    it('reuses one Resend client across sends', async () => {
      config.emailMode = 'live';
      config.resendApiKey = 're_test_key';

      await service.requestLink('one@example.com', 'tenant-a');
      await service.requestLink('two@example.com', 'tenant-a');

      expect(mockResendSend).toHaveBeenCalledTimes(2);
      expect(mockResendConstructor).toHaveBeenCalledTimes(1);
    });

    it('sends to the redirect address in redirect mode and names the original recipient', async () => {
      config.emailMode = 'redirect';
      config.resendApiKey = 're_test_key';
      config.resendRedirectEmail = 'qa-inbox@example.com';

      const token = await service.requestLink('user@example.com', 'tenant-a');

      expect(mockResendSend).toHaveBeenCalledTimes(1);
      const message = mockResendSend.mock.calls[0][0];
      expect(message.to).toBe('qa-inbox@example.com');
      expect(message.subject).toBe('[REDIRECT] Sign-in link for user@example.com');
      expect(message.html).toContain('<strong>Originally for:</strong> user@example.com');
      expect(message.html).toContain(`token=${token}`);
    });

    it('falls back to the original recipient in redirect mode with no redirect address', async () => {
      config.emailMode = 'redirect';
      config.resendApiKey = 're_test_key';
      config.resendRedirectEmail = '';

      await service.requestLink('user@example.com', 'tenant-a');

      expect(mockResendSend.mock.calls[0][0].to).toBe('user@example.com');
    });

    it.each(['live', 'redirect'] as const)(
      'still returns the token when Resend reports an error in %s mode',
      async (emailMode) => {
        config.emailMode = emailMode;
        config.resendApiKey = 're_test_key';
        mockResendSend.mockResolvedValue({
          data: null,
          error: { name: 'validation_error', message: 'bad from address' },
        });

        const token = await service.requestLink('user@example.com', 'tenant-a');

        expect(token).toMatch(/^[a-f0-9]{64}$/);
        expect(storedItems.at(-1)?.tokenHash).toBe(hashToken(token!));
      },
    );

    it.each(['live', 'redirect'] as const)(
      'still returns the token when the Resend call throws in %s mode',
      async (emailMode) => {
        config.emailMode = emailMode;
        config.resendApiKey = 're_test_key';
        mockResendSend.mockRejectedValue(new Error('network down'));

        await expect(service.requestLink('user@example.com', 'tenant-a')).resolves.toMatch(
          /^[a-f0-9]{64}$/,
        );
      },
    );

    it('stores the token but sends no email when the email is suppressed', async () => {
      config.emailMode = 'live';
      config.resendApiKey = 're_test_key';

      const token = await service.requestLink('user@example.com', 'tenant-a', true);

      expect(mockResendSend).not.toHaveBeenCalled();
      expect(storedItems.at(-1)).toMatchObject({
        entityType: 'AUTH_TOKEN',
        tokenHash: hashToken(token!),
      });
    });
  });

  describe('verify', () => {
    it('consumes the token, rotates the session version and returns the session', async () => {
      const rawToken = randomBytes(32).toString('hex');
      mockDb.query.mockResolvedValue([
        authTokenRecord(randomBytes(32).toString('hex'), {
          SK: 'AUTH_TOKEN#other@example.com',
          email: 'other@example.com',
        }),
        authTokenRecord(rawToken),
      ]);

      const session = await service.verify(rawToken, 'tenant-a');

      expect(session.email).toBe('user@example.com');
      expect(session.tenantSlug).toBe('tenant-a');
      expect(session.sessionVersion).toMatch(/^[a-f0-9]{32}$/);

      expect(mockDb.query).toHaveBeenCalledWith(
        'test-table',
        'PK = :pk AND begins_with(SK, :skPrefix)',
        { ':pk': 'TENANT#tenant-a', ':skPrefix': 'AUTH_TOKEN#' },
      );
      // Only the matching token is consumed, not the other user's.
      expect(mockDb.deleteItem).toHaveBeenCalledTimes(1);
      expect(mockDb.deleteItem).toHaveBeenCalledWith('test-table', {
        PK: 'TENANT#tenant-a',
        SK: 'AUTH_TOKEN#user@example.com',
      });
      expect(mockDb.updateItem).toHaveBeenCalledTimes(1);
      const [table, key, expression, values] = mockDb.updateItem.mock.calls[0];
      expect(table).toBe('test-table');
      expect(key).toEqual({ PK: 'TENANT#tenant-a', SK: 'TENANT_ADMIN' });
      expect(expression).toBe('SET sessionVersion = :sv, updatedAt = :ua');
      expect(values[':sv']).toBe(session.sessionVersion);
    });

    it('issues a different session version on every verify', async () => {
      const first = randomBytes(32).toString('hex');
      const second = randomBytes(32).toString('hex');
      mockDb.query
        .mockResolvedValueOnce([authTokenRecord(first)])
        .mockResolvedValueOnce([authTokenRecord(second)]);

      const sessionA = await service.verify(first, 'tenant-a');
      const sessionB = await service.verify(second, 'tenant-a');

      expect(sessionA.sessionVersion).not.toBe(sessionB.sessionVersion);
    });

    it('verifies a token produced by requestLink', async () => {
      const token = await service.requestLink('user@example.com', 'tenant-a');
      mockDb.query.mockResolvedValue(
        storedItems.filter((item) => item.entityType === 'AUTH_TOKEN'),
      );

      await expect(service.verify(token!, 'tenant-a')).resolves.toMatchObject({
        email: 'user@example.com',
        tenantSlug: 'tenant-a',
      });
    });

    it('rejects an unknown token without consuming anything', async () => {
      mockDb.query.mockResolvedValue([authTokenRecord(randomBytes(32).toString('hex'))]);

      await expect(service.verify('not-the-token', 'tenant-a')).rejects.toThrow(
        new UnauthorizedException('Invalid or expired link'),
      );
      expect(mockDb.deleteItem).not.toHaveBeenCalled();
      expect(mockDb.updateItem).not.toHaveBeenCalled();
    });

    it('rejects a stored hash of a different length', async () => {
      const rawToken = randomBytes(32).toString('hex');
      mockDb.query.mockResolvedValue([
        authTokenRecord(rawToken, { tokenHash: hashToken(rawToken).slice(0, 32) }),
      ]);

      await expect(service.verify(rawToken, 'tenant-a')).rejects.toThrow(UnauthorizedException);
    });

    it('rejects a token from another tenant because the lookup is tenant scoped', async () => {
      const rawToken = randomBytes(32).toString('hex');
      const tenantAToken = authTokenRecord(rawToken);
      mockDb.query.mockImplementation(
        (_table: string, _expression: string, values: Record<string, string>) =>
          values[':pk'] === 'TENANT#tenant-a' ? [tenantAToken] : [],
      );

      await expect(service.verify(rawToken, 'tenant-b')).rejects.toThrow(UnauthorizedException);
      expect(mockDb.deleteItem).not.toHaveBeenCalled();
      expect(mockDb.updateItem).not.toHaveBeenCalled();
    });

    it('rejects a record whose tenantSlug does not match the request tenant', async () => {
      const rawToken = randomBytes(32).toString('hex');
      mockDb.query.mockResolvedValue([
        authTokenRecord(rawToken, { PK: 'TENANT#tenant-b', tenantSlug: 'tenant-a' }),
      ]);

      await expect(service.verify(rawToken, 'tenant-b')).rejects.toThrow(
        new UnauthorizedException('Invalid or expired link'),
      );
      expect(mockDb.deleteItem).not.toHaveBeenCalled();
      expect(mockDb.updateItem).not.toHaveBeenCalled();
    });

    it('deletes an expired token and rejects without rotating the session', async () => {
      const rawToken = randomBytes(32).toString('hex');
      mockDb.query.mockResolvedValue([
        authTokenRecord(rawToken, { expiresAt: new Date(Date.now() - 1000).toISOString() }),
      ]);

      await expect(service.verify(rawToken, 'tenant-a')).rejects.toThrow(
        new UnauthorizedException('Invalid or expired link'),
      );
      expect(mockDb.deleteItem).toHaveBeenCalledWith('test-table', {
        PK: 'TENANT#tenant-a',
        SK: 'AUTH_TOKEN#user@example.com',
      });
      expect(mockDb.updateItem).not.toHaveBeenCalled();
    });

    it('rejects without touching the database when magic-link auth is disabled', async () => {
      config.authProvider = 'none';

      await expect(service.verify('any-token', 'tenant-a')).rejects.toThrow(
        new UnauthorizedException('Magic-link auth is disabled'),
      );
      expect(mockDb.query).not.toHaveBeenCalled();
    });
  });

  describe('validateSession', () => {
    const payload = (overrides: Record<string, unknown> = {}) => ({
      email: 'admin@tenant-a.com',
      tenantSlug: 'tenant-a',
      iat: Date.now(),
      sessionVersion: 'v1',
      ...overrides,
    });

    it('accepts a fresh session whose version matches the tenant admin record', async () => {
      mockDb.getItem.mockResolvedValue(adminRecord('tenant-a', 'v1'));

      await expect(service.validateSession(payload(), 'tenant-a')).resolves.toBe(true);
      expect(mockDb.getItem).toHaveBeenCalledWith('test-table', {
        PK: 'TENANT#tenant-a',
        SK: 'TENANT_ADMIN',
      });
    });

    it('rejects a session cookie presented to a different tenant', async () => {
      mockDb.getItem.mockResolvedValue(adminRecord('tenant-b', 'v1'));

      await expect(service.validateSession(payload(), 'tenant-b')).resolves.toBe(false);
      expect(mockDb.getItem).not.toHaveBeenCalled();
    });

    it('rejects a session older than the max age and accepts one just inside it', async () => {
      mockDb.getItem.mockResolvedValue(adminRecord('tenant-a', 'v1'));
      const maxAge = config.sessionMaxAgeDays * 24 * 60 * 60 * 1000;

      await expect(
        service.validateSession(payload({ iat: Date.now() - maxAge - 1000 }), 'tenant-a'),
      ).resolves.toBe(false);
      await expect(
        service.validateSession(payload({ iat: Date.now() - maxAge + 60_000 }), 'tenant-a'),
      ).resolves.toBe(true);
    });

    it('rejects a legacy session with no sessionVersion', async () => {
      mockDb.getItem.mockResolvedValue(adminRecord('tenant-a', 'v1'));

      await expect(
        service.validateSession(payload({ sessionVersion: undefined }), 'tenant-a'),
      ).resolves.toBe(false);
      expect(mockDb.getItem).not.toHaveBeenCalled();
    });

    it('rejects when the tenant has no admin record', async () => {
      mockDb.getItem.mockResolvedValue(null);

      await expect(service.validateSession(payload(), 'tenant-a')).resolves.toBe(false);
    });

    it('rejects a session issued before the version was rotated', async () => {
      mockDb.getItem.mockResolvedValue(adminRecord('tenant-a', 'v2'));

      await expect(service.validateSession(payload(), 'tenant-a')).resolves.toBe(false);
    });

    it('rejects every session when magic-link auth is disabled', async () => {
      config.authProvider = 'oidc';
      mockDb.getItem.mockResolvedValue(adminRecord('tenant-a', 'v1'));

      await expect(service.validateSession(payload(), 'tenant-a')).resolves.toBe(false);
      expect(mockDb.getItem).not.toHaveBeenCalled();
    });
  });

  describe('API tokens with magic-link auth disabled', () => {
    beforeEach(() => {
      config.authProvider = 'oidc';
    });

    it('does not issue API tokens', async () => {
      mockDb.getItem.mockResolvedValue(adminRecord('tenant-a'));

      await expect(service.issueApiToken('admin@tenant-a.com', 'tenant-a')).rejects.toThrow(
        new UnauthorizedException('Magic-link auth is disabled'),
      );
      expect(mockDb.putItem).not.toHaveBeenCalled();
    });

    it('does not validate a previously issued API token', async () => {
      const rawToken = randomBytes(32).toString('hex');
      mockDb.query.mockResolvedValue([
        {
          PK: 'TENANT#tenant-a',
          SK: 'API_TOKEN#abc123',
          tokenHash: hashToken(rawToken),
          email: 'admin@tenant-a.com',
          tenantSlug: 'tenant-a',
          expiresAt: new Date(Date.now() + 86400000).toISOString(),
        },
      ]);

      await expect(service.validateApiToken(rawToken, 'tenant-a')).resolves.toBeNull();
      expect(mockDb.query).not.toHaveBeenCalled();
    });
  });

  describe('issueApiToken expiry', () => {
    it('stores an expiry at the session max age with a ttl shortly after', async () => {
      mockDb.getItem.mockResolvedValue(adminRecord('tenant-a'));
      const before = Date.now();

      await service.issueApiToken('admin@tenant-a.com', 'tenant-a');

      const maxAge = config.sessionMaxAgeDays * 24 * 60 * 60 * 1000;
      const expiresAt = new Date(storedItems[0].expiresAt as string).getTime();
      expect(expiresAt).toBeGreaterThanOrEqual(before + maxAge);
      expect(expiresAt).toBeLessThanOrEqual(Date.now() + maxAge);
      expect(storedItems[0].ttl).toBe(Math.floor(expiresAt / 1000) + 300);
      expect(storedItems[0].SK).toMatch(/^API_TOKEN#[a-f0-9]{32}$/);
    });
  });
});
