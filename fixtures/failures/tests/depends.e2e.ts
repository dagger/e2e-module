import { test } from '@e2e-dev/web';
import { expect } from 'e2e';

test('needs the session', { session: 'broken' }, async ({ app, screen }) => {
  await app.open('/private');
  await expect(screen.getByRole('heading')).toBeVisible();
});
