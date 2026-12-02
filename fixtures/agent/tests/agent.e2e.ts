import { test } from '@e2e-dev/web';
import { expect } from 'e2e';

test('adds an item', async ({ agent, app, screen }) => {
  await app.open('/');
  await agent.act('add an item to the list');
  await expect(screen.getByRole('status')).toHaveText('1 items');
});
