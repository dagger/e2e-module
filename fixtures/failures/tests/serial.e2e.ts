import { describe, test } from '@e2e-dev/web';
import { expect } from 'e2e';

describe('steps', { serial: true }, () => {
  test('first', async ({ app, screen }) => {
    await app.open('/');
    await expect(screen.getByRole('heading', 'Missing heading')).toBeVisible();
  });

  test('second', async ({ screen }) => {
    await expect(screen.getByRole('heading', 'Fixture')).toBeVisible();
  });
});
