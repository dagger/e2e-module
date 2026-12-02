// An OpenAI-compatible model that knows one move: tap the "Add item" button,
// then conclude. Stands in for a real model when recording agent steps.
import http from 'node:http';

http
  .createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => {
      body += chunk;
    });
    req.on('end', () => {
      if (!req.url.endsWith('/chat/completions')) return res.writeHead(404).end();
      if (req.headers.authorization !== 'Bearer fixture-key')
        return res.writeHead(401).end('{"error":{"message":"bad key"}}');
      const { messages } = JSON.parse(body);
      const acted = messages.some((message) => message.role === 'tool');
      const button = /#(n\d+) button "Add item"/.exec(
        JSON.stringify(messages).replaceAll('\\"', '"'),
      )?.[1];
      const [name, args] = acted
        ? ['complete_step', { status: 'passed', summary: 'Added an item.' }]
        : ['tap', { target: button }];
      const message = {
        role: 'assistant',
        content: null,
        tool_calls: [
          {
            id: `call_${Date.now()}`,
            type: 'function',
            function: { name, arguments: JSON.stringify(args) },
          },
        ],
      };
      res.writeHead(200, { 'content-type': 'application/json' }).end(
        JSON.stringify({
          id: 'fixture',
          object: 'chat.completion',
          created: 1,
          model: 'fixture',
          choices: [{ index: 0, finish_reason: 'tool_calls', message }],
          usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
        }),
      );
    });
  })
  .listen(Number(process.env.MODEL_PORT ?? 9999), process.env.HOST ?? '0.0.0.0');
