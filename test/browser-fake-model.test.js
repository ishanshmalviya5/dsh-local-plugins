import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { FAKE_REPLY, startFakeModel, userText } from './browser/fake-model.mjs';

const ask = { model: 'deepseek-flash', stream: true, messages: [{ role: 'user', content: [{ type: 'text', text: 'hello' }] }] };
const events = (body) => body.trim().split('\n\n').map((frame) => JSON.parse(frame.split('\n').find((l) => l.startsWith('data: ')).slice(6)));

test('answers a streamed Messages request on loopback and records what was sent', async (t) => {
  const model = await startFakeModel();
  t.after(() => model.close());
  assert.equal(new URL(model.url).hostname, '127.0.0.1');

  const res = await fetch(`${model.url}/anthropic/v1/messages`, { method: 'POST', body: JSON.stringify(ask) });
  assert.equal(res.headers.get('content-type'), 'text/event-stream');
  const got = events(await res.text());

  assert.deepEqual(got.map((e) => e.type), ['message_start', 'content_block_start', 'content_block_delta', 'content_block_stop', 'message_delta', 'message_stop']);
  assert.equal(got[2].delta.text, FAKE_REPLY);
  assert.equal(got[4].delta.stop_reason, 'end_turn');
  assert.deepEqual(model.requests, [ask]);
  assert.equal(userText(model.requests[0]), 'hello');
});

test('used as a proxy, it refuses and records every outside destination', async (t) => {
  const model = await startFakeModel();
  t.after(() => model.close());
  const { port } = new URL(model.url);
  const status = (options) => new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, ...options });
    req.on('connect', (res, socket) => { socket.destroy(); resolve(res.statusCode); });
    req.on('response', (res) => { res.resume(); resolve(res.statusCode); });
    req.on('error', reject).end();
  });

  assert.equal(await status({ method: 'CONNECT', path: 'api.example.com:443' }), 403);
  assert.equal(await status({ path: 'http://example.com/v1/messages', method: 'POST' }), 403);
  assert.deepEqual(model.blocked, ['api.example.com:443', 'http://example.com/v1/messages']);
  assert.deepEqual(model.requests, []);
});
