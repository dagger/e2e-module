import { createServer } from 'node:http';
import { expect, test } from 'e2e';

test('requests', async ({ request }) => {
  const server = createServer((_request, response) => response.end('ok')).listen(4175);
  const response = await request.get('http://127.0.0.1:4175/health');
  expect(response.status).toBe(200);
  server.close();
});
