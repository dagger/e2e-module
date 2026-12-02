// A stand-in for Dagger's OpenTelemetry endpoint, in e2e's runner process:
// keeps what the module's reporter exports, and writes it to the run's output
// directory as a tree, for the telemetry check to compare.
import { mkdirSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { gunzipSync } from 'node:zlib';

// The span Dagger would have for the exec.
const PARENT = '00f067aa0ba902b7';

const spans = new Map();
const logs = [];

/** A protobuf message's values by field number. */
function decode(bytes) {
  const fields = new Map();
  let at = 0;
  const varint = () => {
    let value = 0n;
    for (let shift = 0n; ; shift += 7n) {
      const byte = bytes[at++];
      value |= BigInt(byte & 0x7f) << shift;
      if (byte < 0x80) return value;
    }
  };
  while (at < bytes.length) {
    const tag = Number(varint());
    let value;
    if ((tag & 7) === 0) {
      value = varint();
    } else if ((tag & 7) === 1) {
      value = bytes.readBigUInt64LE(at);
      at += 8;
    } else if ((tag & 7) === 2) {
      const length = Number(varint());
      value = bytes.subarray(at, at + length);
      at += length;
    } else {
      value = bytes.readUInt32LE(at);
      at += 4;
    }
    fields.set(tag >> 3, [...(fields.get(tag >> 3) ?? []), value]);
  }
  return fields;
}

const all = (message, field) => message.get(field) ?? [];
const one = (message, field) => all(message, field)[0];
const text = (message, field) => one(message, field)?.toString('utf8') ?? '';
const hex = (message, field) => one(message, field)?.toString('hex') ?? '';

function attributes(message, field) {
  const entries = all(message, field).map((bytes) => {
    const pair = decode(bytes);
    const value = decode(one(pair, 2));
    return [
      text(pair, 1),
      value.has(1) ? text(value, 1) : Number(one(value, 2) ?? one(value, 3) ?? 0n),
    ];
  });
  return Object.fromEntries(entries);
}

/** The records of an export request: resources (1), their scopes (2), and their records (2). */
function records(body) {
  return all(decode(body), 1)
    .flatMap((resource) => all(decode(resource), 2))
    .flatMap((scope) => all(decode(scope), 2))
    .map(decode);
}

function addSpan(message) {
  const span = {
    id: hex(message, 2),
    parent: hex(message, 4),
    name: text(message, 5),
    ended: (one(message, 8) ?? 0n) !== 0n,
    attributes: attributes(message, 9),
    exception: all(message, 11).some((event) => text(decode(event), 2) === 'exception'),
    status: message.has(15) ? Number(one(decode(one(message, 15)), 3) ?? 0n) : 0,
  };
  // Dagger's SDK exports a span as it starts, then again once it ended.
  if (span.ended || !spans.has(span.id)) spans.set(span.id, span);
}

function addLog(message) {
  const stream = attributes(message, 6)['stdio.stream'] === 2 ? 'stderr' : 'stdout';
  logs.push({
    span: hex(message, 10),
    stream,
    body: text(decode(one(message, 5)), 1)
      .trim()
      .split('\n')[0],
  });
}

function describe(span) {
  const a = span.attributes;
  const notes = [
    a['test.suite.run.status'] && `suite=${a['test.suite.run.status']}`,
    a['test.case.result.status'] && `case=${a['test.case.result.status']}`,
    a['test.case.name'],
    a['dagger.io/ui.boundary'] && 'boundary',
    span.exception && 'exception',
    !span.ended && 'OPEN',
    ...logs.filter((log) => log.span === span.id).map((log) => `${log.stream}: ${log.body}`),
  ].filter(Boolean);
  return `${span.name}${['', ' OK', ' ERROR'][span.status]}${notes.length > 0 ? ` (${notes.join('; ')})` : ''}`;
}

function tree() {
  const lines = [];
  const visit = (parent, depth) => {
    const children = [...spans.values()].filter((span) => span.parent === parent);
    children.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const span of children) {
      lines.push('  '.repeat(depth) + describe(span));
      visit(span.id, depth + 1);
    }
  };
  visit(PARENT, 0);
  const outside = spans.size - lines.length;
  if (outside > 0) lines.push(`${outside} spans outside the exec's span`);
  return `${lines.join('\n')}\n`;
}

/** Starts collecting, and points this process's OpenTelemetry at it. */
export async function collect() {
  const server = http.createServer((request, response) => {
    const chunks = [];
    request.on('data', (chunk) => chunks.push(chunk));
    request.on('end', () => {
      const sent = Buffer.concat(chunks);
      const body = request.headers['content-encoding'] === 'gzip' ? gunzipSync(sent) : sent;
      if (request.url === '/v1/traces') records(body).forEach(addSpan);
      if (request.url === '/v1/logs') records(body).forEach(addLog);
      mkdirSync('.dagger-e2e', { recursive: true });
      writeFileSync('.dagger-e2e/spans.txt', tree());
      response.writeHead(200, { 'content-type': 'application/x-protobuf' }).end();
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  server.unref();
  const origin = `http://127.0.0.1:${server.address().port}`;
  for (const signal of ['TRACES', 'LOGS']) {
    process.env[`OTEL_EXPORTER_OTLP_${signal}_ENDPOINT`] = `${origin}/v1/${signal.toLowerCase()}`;
    process.env[`OTEL_EXPORTER_OTLP_${signal}_PROTOCOL`] = 'http/protobuf';
  }
  process.env.TRACEPARENT = `00-4bf92f3577b34da6a3ce929d0e0e4736-${PARENT}-01`;
}
