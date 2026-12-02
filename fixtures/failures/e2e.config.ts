import { web } from '@e2e-dev/web';
import { defineConfig } from 'e2e';

const tests = ['tests/**/*.e2e.ts', '!tests/wip/**'];

const config = defineConfig({
  retries: 0,
  assertionTimeout: 1_000,
  tests,
  targets: [
    {
      engine: web(),
      app: {
        url: 'http://localhost:4173',
        command: { executable: 'node', args: ['server.mjs'], env: { PORT: '4173' } },
      },
    },
  ],
});

export default config;
