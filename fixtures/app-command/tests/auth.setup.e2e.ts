import { test } from '@e2e-dev/web';
import { expect } from 'e2e';

test.setup('sign in', { sessions: ['ada'] }, async ({ app, screen, session }) => {
  await app.open('/login');
  await expect(screen.getByRole('heading', 'Login')).toBeVisible();
  await session.save('ada');
});
