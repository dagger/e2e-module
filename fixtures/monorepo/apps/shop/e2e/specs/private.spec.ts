import { test } from '@e2e-dev/web';
import { expect } from 'e2e';

test('signs in', async ({ app, screen }) => {
  await app.open('/login');
  await app.open('/private');
  await expect(screen.getByRole('heading', 'Welcome, ada')).toBeVisible();
});
