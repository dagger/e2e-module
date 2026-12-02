import { test } from '@e2e-dev/web';
import { heading } from '@fixture/labels';
import { credentials, expect } from 'e2e';

test('shows its heading', async ({ app, screen }) => {
  expect(app.baseUrl).toBe('http://localhost:3000');
  expect(credentials.user('admin').username).toBe('admin');
  await app.open('/');
  await expect(screen.getByRole('heading', heading)).toBeVisible();
});
