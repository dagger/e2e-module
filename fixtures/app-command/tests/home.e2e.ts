import { describe, test } from '@e2e-dev/web';
import { expect } from 'e2e';

describe('home', () => {
  test('shows its heading', async ({ app, screen }) => {
    console.log('console output of a test');
    await app.open('/');
    await expect(screen.getByRole('heading', 'Fixture')).toBeVisible();
  });

  test('adds an item', async ({ app, screen }) => {
    await app.open('/');
    await screen.getByRole('button', 'Add item').tap();
    await expect(screen.getByRole('status')).toHaveText('1 items');
  });
});

describe('items', { serial: true }, () => {
  test('starts empty', async ({ app, screen }) => {
    await app.open('/');
    await expect(screen.getByRole('listitem')).toHaveCount(0);
  });

  test('keeps the page open', async ({ screen }) => {
    await expect(screen.getByRole('heading', 'Fixture')).toBeVisible();
  });
});

test.skip('is not written yet', async () => {});
