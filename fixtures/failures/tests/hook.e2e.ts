import { beforeAll, describe, test } from '@e2e-dev/web';

describe('hooked', () => {
  beforeAll(async () => {
    throw new Error('the beforeAll hook failed');
  });

  test('never runs', async ({ app }) => {
    await app.open('/');
  });
});
