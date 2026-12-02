import { test } from '@e2e-dev/web';
import { expect } from 'e2e';

test.setup('sign in', { sessions: ['broken'] }, async ({ app, screen, session }) => {
  await app.open('/login');
  await expect(screen.getByRole('heading', 'Not the login page')).toBeVisible();
  await session.save('broken');
});
