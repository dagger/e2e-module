import { mobile } from '@e2e-dev/mobile';
import { web } from '@e2e-dev/web';
import type { E2EConfig } from 'e2e';
import { base } from './base.ts';

const app = {
  url: process.env.APP_URL ?? 'http://localhost:3000',
  command: { executable: 'pnpm', args: ['dev'], reuseExisting: true },
};

export default {
  ...base,
  targets: [
    { name: 'chromium', engine: web(), app },
    { name: 'firefox', engine: web({ browser: 'firefox' }), app },
    { name: 'ios', engine: mobile({ platform: 'ios' }), app: { bundleId: 'com.example.shop' } },
  ],
  credentials: { admin: { username: 'admin', password: process.env.E2E_USER_ADMIN_PASSWORD ?? '' } },
} satisfies E2EConfig;
