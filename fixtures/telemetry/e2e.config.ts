import type { E2EConfig } from 'e2e';

// Workers load the config too; the runner's collector is enough.
if (process.env.E2E_DEV_COLLECT && !process.env.E2E_DEV_COLLECTING) {
  process.env.E2E_DEV_COLLECTING = '1';
  const { collect } = await import('./collector.mjs');
  await collect();
}

export default {
  retries: 1,
  targets: [{ name: 'api', platform: 'api' }],
} satisfies E2EConfig;
