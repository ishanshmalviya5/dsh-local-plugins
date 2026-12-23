// A stand-in for the model API, for agent flows in the browser suite. It listens
// on 127.0.0.1 only, records every Messages request dsh sends and answers each
// with the same short streamed reply. It is also the test dsh's HTTP(S) proxy,
// so anything dsh tries to reach outside this machine ends here, refused.
import http from 'node:http';

export const FAKE_REPLY = 'Fake model reply.';
export const FAKE_KEY = 'fake-key-not-a-real-one';

/** The environment that points a dsh process at the fake model on `port`. */
export function fakeModelEnv(port) {
  const url = `http://127.0.0.1:${port}`;
  return {
    DEEPSEEK_BASE_URL: `${url}/anthropic`,
    DEEPSEEK_API_KEY: FAKE_KEY,
    DSH_TELEMETRY_DISABLED: '1',
    HTTP_PROXY: url,
    HTTPS_PROXY: url,
    http_proxy: url,
    https_proxy: url,
    NO_PROXY: '127.0.0.1,localhost',
    no_proxy: '127.0.0.1,localhost',
  };
}

/** The text of the user messages of one recorded request. */
export function userText(request) {
  return request.messages.filter((m) => m.role === 'user')
    .flatMap((m) => (typeof m.content === 'string' ? [m.content] : m.content.filter((b) => b.type === 'text').map((b) => b.text)))
    .join('\n');
}

function reply(res, model) {
  const send = (data) => res.write(`event: ${data.type}\ndata: ${JSON.stringify(data)}\n\n`);
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  send({ type: 'message_start', message: { id: 'msg_fake', type: 'message', role: 'assistant', model, content: [], usage: { input_tokens: 1, output_tokens: 0 } } });
  send({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } });
  send({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: FAKE_REPLY } });
  send({ type: 'content_block_stop', index: 0 });
  send({ type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 1 } });
  send({ type: 'message_stop' });
  res.end();
}

/**
 * Start the fake model. `requests` holds the parsed body of every Messages
 * request, in order; `blocked` the outside destinations that were refused.
 */
export async function startFakeModel({ port = 0 } = {}) {
  const requests = [];
  const blocked = [];
  const model = { down: false }; // set `down` to refuse every request
  const server = http.createServer((req, res) => {
    if (!req.url.startsWith('/')) { // an absolute URL: a proxied request
      blocked.push(req.url);
      res.writeHead(403).end();
      return;
    }
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      if (req.method !== 'POST' || req.url !== '/anthropic/v1/messages') {
        res.writeHead(404).end();
        return;
      }
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      requests.push(body);
      if (model.down) { // no model for this key
        res.writeHead(401, { 'content-type': 'application/json' }).end(JSON.stringify({ type: 'error', error: { type: 'authentication_error', message: 'no model is available' } }));
        return;
      }
      reply(res, body.model);
    });
  });
  server.on('connect', (req, socket) => {
    blocked.push(req.url);
    socket.on('error', () => {});
    socket.end('HTTP/1.1 403 Forbidden\r\n\r\n');
  });
  await new Promise((resolve, reject) => server.once('error', reject).listen(port, '127.0.0.1', resolve));
  Object.assign(model, {
    url: `http://127.0.0.1:${server.address().port}`,
    requests,
    blocked,
    close: () => new Promise((resolve) => {
      server.close(resolve);
      server.closeAllConnections();
    }),
  });
  return model;
}
