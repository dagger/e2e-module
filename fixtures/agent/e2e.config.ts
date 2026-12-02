import { web } from '@e2e-dev/web';
import type { E2EConfig } from 'e2e';

// No agents: the module provides the model.
export default {
  targets: [
    {
      name: 'chromium',
      engine: web(),
      app: {
        url: 'http://127.0.0.1:0',
        command: { executable: 'node', args: ['server.mjs'], env: { PORT: '{port}', HOST: '127.0.0.1' } },
      },
    },
  ],
} satisfies E2EConfig;
