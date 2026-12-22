import { spawnSync } from 'node:child_process';

// RECRUITING_E2E=1 writes the build to .next-e2e (see next.config.ts), so this
// never overwrites the real production build in .next.
const env = {
  ...process.env,
  RECRUITING_E2E: '1',
  NEXT_PUBLIC_SUPABASE_URL: 'http://127.0.0.1:54549',
  NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: 'synthetic-test-key',
  SUPABASE_SERVICE_ROLE_KEY: 'synthetic-test-service-key',
  OPENAI_API_KEY: '',
  OPENAI_MODEL: '',
  APP_URL: 'http://127.0.0.1:3100',
};

const build = spawnSync(
  process.execPath,
  ['node_modules/next/dist/bin/next', 'build', '--webpack'],
  { stdio: 'inherit', env }
);
if (build.status !== 0) process.exit(build.status || 1);

const tests = spawnSync(
  process.execPath,
  [
    'node_modules/@playwright/test/cli.js',
    'test',
    '-c',
    'tests/playwright/playwright.config.mjs',
    ...process.argv.slice(2),
  ],
  { stdio: 'inherit', env }
);
process.exit(tests.status || 0);
