import { web } from '@e2e-dev/web';

/** @type {import('e2e').E2EConfig} */
export default {
  tests: 'tests/**/*.e2e.mjs',
  targets: [
    {
      engine: web(),
      app: { url: 'localhost:4174', command: { executable: 'node', args: ['server.mjs'], env: { PORT: '4174' } } },
    },
  ],
};
