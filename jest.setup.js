process.env.DYNAMODB_TABLE = 'test-table';
process.env.TENANT_RESOLUTION_MODE = 'fixed';
process.env.APP_TENANT_ID = 'test-tenant';
process.env.AWS_REGION = 'us-east-1';
process.env.COOKIE_SECRET = 'test-cookie-secret';
process.env.EMAIL_MODE = 'noop';
process.env.RESEND_API_KEY = 're_test_fake_key_for_tests';
// Tests see a local process wherever they run. CodeBuild containers carry the
// ECS metadata variables, which would otherwise make config report 'ecs'.
process.env.COMPUTE_PLATFORM = 'local';
