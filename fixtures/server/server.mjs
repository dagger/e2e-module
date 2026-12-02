// The app the fixtures test. Prints nothing; listens on PORT.
import http from 'node:http';

const page = (title, body) =>
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${title}</title></head><body><main>${body}</main></body></html>`;
http
  .createServer((req, res) => {
    const { pathname } = new URL(req.url, 'http://app');
    const signedIn = /(?:^|; )user=/.test(req.headers.cookie ?? '');
    const html = (body, headers = {}) =>
      res.writeHead(200, { 'content-type': 'text/html', ...headers }).end(body);
    if (pathname === '/health') return res.writeHead(200).end('ok');
    if (pathname === '/login')
      return html(page('Login', '<h1>Login</h1>'), { 'set-cookie': 'user=ada; Path=/' });
    if (pathname === '/private')
      return html(page('Private', signedIn ? '<h1>Welcome, ada</h1>' : '<h1>Signed out</h1>'));
    return html(
      page(
        'Fixture',
        `<h1>Fixture</h1><button id="add">Add item</button><ul aria-label="Items"></ul><p role="status">0 items</p>
        <script>let n = 0; document.getElementById('add').onclick = () => { n++; const li = document.createElement('li'); li.textContent = 'Item ' + n; document.querySelector('ul').append(li); document.querySelector('[role=status]').textContent = n + ' items'; };</script>`,
      ),
    );
  })
  .listen(Number(process.env.PORT ?? 8080), process.env.HOST ?? '0.0.0.0');
