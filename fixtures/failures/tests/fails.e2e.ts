import { test } from '@e2e-dev/web';
import { expect } from 'e2e';

test('has another title', async ({ app, browser }) => {
  await app.open('/');
  await expect(browser).toHaveTitle('Something else');
});
