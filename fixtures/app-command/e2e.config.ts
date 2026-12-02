import { web } from '@e2e-dev/web';
import type { E2EConfig } from 'e2e';

export default {
  // tests: 'nowhere/**' is not a setting, only a comment
  targets: [
    {
      name: 'chromium',
      engine: web(),
      app: {
        url: 'http://127.0.0.1:0',
        command: { executable: 'node', args: ['server.mjs'], env: { PORT: '{port}', HOST: '127.0.0.1' } },
        readyUrl: 'http://127.0.0.1:{port}/health',
      },
    },
  ],
} satisfies E2EConfig;
