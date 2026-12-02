import { test } from '@e2e-dev/web';
import { expect } from 'e2e';

test('passes', async ({ app, browser }) => {
  await app.open('/');
  await expect(browser).toHaveTitle('Fixture');
});
