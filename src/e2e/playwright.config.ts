import { defineConfig } from '@playwright/test';

// The built app (see build-app.sh) served by the real backend on a port of
// its own, against DynamoDB Local. Start the database first:
//   docker compose up -d dynamodb-local
export const PORT = 3100;
export const DYNAMODB_ENDPOINT = process.env.E2E_DYNAMODB_ENDPOINT || 'http://localhost:8000';
export const DYNAMODB_TABLE = 'reference-architecture-e2e';
// Signs the session cookie, and doubles as the header that makes
// POST /api/auth/request-link hand back the token instead of emailing it.
export const COOKIE_SECRET = 'e2e-cookie-secret';

export default defineConfig({
  testDir: './tests',
  globalSetup: './global-setup.ts',
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: 0,
  reporter: [['list']],
  timeout: 30_000,
  use: {
    // System Chrome locally, so no browser download is needed. CI runs the
    // bundled browser after `playwright install chromium`.
    channel: process.env.CI ? undefined : 'chrome',
    // Wide enough for the one-line record rows and the key beside the list.
    viewport: { width: 1280, height: 900 },
    trace: 'retain-on-failure',
  },
  webServer: {
    command: 'node app-build/dist/backend/main.js',
    // Run from here, not the repo root, so the app does not pick up the
    // developer's own .env.
    cwd: __dirname,
    url: `http://localhost:${PORT}/api/config`,
    reuseExistingServer: false,
    env: {
      PORT: String(PORT),
      BASE_DOMAIN: 'localhost',
      // One tenant per subdomain, so every test gets a tenant of its own.
      TENANT_RESOLUTION_MODE: 'subdomain',
      AUTH_PROVIDER: 'internal_magic_link',
      COMPUTE_PLATFORM: 'local',
      DYNAMODB_ENDPOINT,
      DYNAMODB_TABLE,
      AWS_REGION: 'us-east-1',
      AWS_ACCESS_KEY_ID: 'dummy',
      AWS_SECRET_ACCESS_KEY: 'dummy',
      COOKIE_SECRET,
      EMAIL_MODE: 'noop',
    },
  },
});
