import { test } from '@e2e-dev/web';
import { expect } from 'e2e';

test('is signed in', { session: 'ada' }, async ({ app, screen }) => {
  await app.open('/private');
  await expect(screen.getByRole('heading', 'Welcome, ada')).toBeVisible();
});
