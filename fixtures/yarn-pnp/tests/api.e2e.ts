import { expect, test } from 'e2e';

test('answers', async ({ request }) => {
  const response = await request.get(`${process.env.API_URL}/health`);
  expect(response.status).toBe(200);
});
