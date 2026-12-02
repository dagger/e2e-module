/**
 * Forwards ports on the container's loopback addresses to a bound service.
 * e2e accepts plain HTTP only for loopback hosts, and a config names its
 * app's local URL, so the service answers where the config expects the app.
 *
 *   node loopback.mjs <ready file> <host> <service ports> <app ports>
 *
 * Ports are comma-separated. Every port the service exposes is forwarded
 * as it is; an app port it does not expose goes to its first port. Writes
 * the ready file once every listener is bound or has failed to bind. IPv6 is
 * skipped where the container has none.
 */

import { writeFileSync } from 'node:fs';
import net from 'node:net';

const [ready, host, service, app] = process.argv.slice(2);
const list = (ports) => (ports ?? '').split(',').filter(Boolean).map(Number);

const servicePorts = list(service);
const routes = new Map(servicePorts.map((port) => [port, port]));
for (const port of list(app)) {
  if (port > 0 && !routes.has(port)) routes.set(port, servicePorts[0]);
}

const listeners = [...routes].flatMap(([port, to]) =>
  ['127.0.0.1', '::1'].map((address) => ({ address, port, to })),
);
let pending = listeners.length;
const settle = () => {
  pending--;
  if (pending === 0) writeFileSync(ready, '');
};

for (const { address, port, to } of listeners) {
  net
    .createServer((client) => {
      const upstream = net.connect(to, host);
      client.pipe(upstream).pipe(client);
      upstream.on('error', () => client.destroy());
      client.on('error', () => upstream.destroy());
    })
    .on('error', (error) => {
      if (address === '127.0.0.1')
        console.error(`dagger: cannot forward ${address}:${port} to the service: ${error.message}`);
      settle();
    })
    .listen(port, address, settle);
}
