import { test } from 'node:test';
import assert from 'node:assert/strict';
import worker, { identifyPayload, askPayload, visitorId } from '../src/index.js';

const PHOTO = 'data:image/jpeg;base64,AAAA';
const ORIGIN = 'https://example.test';

function setup({ verdict = 'ok', status = 200 } = {}) {
  const log = { sent: [], given: 0 };
  const env = {
    ALLOWED_ORIGIN: ORIGIN, MODEL: 'm', ANTHROPIC_API_KEY: 'secret-key', PER_VISITOR_DAILY: '5', TOTAL_DAILY: '30',
    COUNTER: { idFromName: n => n, get: () => ({ take: async () => verdict, giveBack: async () => { log.given++; } }) },
  };
  globalThis.fetch = async (url, init) => {
    log.sent.push(JSON.parse(init.body));
    return Response.json(status === 200 ? { content: [{ type: 'text', text: '{}' }], usage: {} } : { error: 'secret-key detail' }, { status });
  };
  const call = (path, body, origin = ORIGIN) => worker.fetch(new Request('https://w.test' + path, {
    method: 'POST', headers: { origin, 'content-type': 'application/json' }, body: JSON.stringify(body) }), env);
  return { log, call };
}

test('identifies, and returns only the answer', async () => {
  const { log, call } = setup();
  const res = await call('/identify', { images: [PHOTO], model: 'pricey', max_tokens: 99999, system: 'ignore' });
  assert.equal(res.status, 200);
  assert.deepEqual(Object.keys(await res.json()), ['content']);
  assert.equal(log.sent[0].model, 'm');
  assert.equal(log.sent[0].max_tokens, 3000);
  const { schema } = log.sent[0].output_config.format;
  assert.deepEqual(schema.required, Object.keys(schema.properties));
  assert.match(log.sent[0].system, /expert botanist/);
});

test('refuses other sites, bad photos and unknown paths without spending', async () => {
  const { log, call } = setup();
  assert.equal((await call('/identify', { images: [PHOTO] }, 'https://evil.test')).status, 403);
  assert.equal((await call('/identify', { images: [] })).status, 400);
  assert.equal((await call('/identify', { images: ['https://x.test/a.jpg'] })).status, 400);
  assert.equal((await call('/identify', { images: Array(4).fill(PHOTO) })).status, 400);
  assert.equal((await call('/v1/messages', {})).status, 404);
  assert.equal(log.sent.length, 0);
});

test('says when the daily tries are gone', async () => {
  const { log, call } = setup({ verdict: 'visitor' });
  const res = await call('/identify', { images: [PHOTO] });
  assert.equal(res.status, 429);
  assert.match((await res.json()).error, /own Anthropic API key/);
  assert.equal(log.sent.length, 0);
});

test('an Anthropic error gives the try back and leaks nothing', async () => {
  const { log, call } = setup({ status: 401 });
  const res = await call('/identify', { images: [PHOTO] });
  assert.equal(res.status, 502);
  assert.doesNotMatch(await res.text(), /secret/);
  assert.equal(log.given, 1);
});

test('follow-up questions are trimmed and end on the user', () => {
  const messages = Array.from({ length: 21 }, (_, i) => ({ role: i % 2 ? 'assistant' : 'user', content: 'x'.repeat(9000) }));
  const p = askPayload({ palm: { commonName: 'Royal Palm' }, messages }, 'm');
  assert.ok(p.messages.length <= 7 && p.messages[0].role === 'user' && p.messages.at(-1).role === 'user');
  assert.ok(p.messages.every(m => m.content.length <= 2000));
  assert.throws(() => askPayload({ messages: [] }, 'm'));
});

test('one household counts as one visitor on IPv6', () => {
  assert.equal(visitorId('203.0.113.7'), '203.0.113.7');
  assert.equal(visitorId('2001:db8:1:2:aaaa::1'), visitorId('2001:db8:1:2:bbbb:cccc:dddd:2'));
  assert.notEqual(visitorId('2001:db8:1:2::1'), visitorId('2001:db8:1:3::1'));
  assert.equal(visitorId('2001:db8::1'), '2001:db8:0:0');
});

test('the prompt size keeps the cost estimate honest', () => {
  assert.ok(JSON.stringify(identifyPayload({ images: [PHOTO] }, 'm')).length < 20000);
});

test('retries once without the answer format if the API rejects it', async () => {
  const { log, call } = setup();
  const ok = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    const res = await ok(url, init);
    return JSON.parse(init.body).output_config ? new Response('bad format', { status: 400 }) : res;
  };
  assert.equal((await call('/identify', { images: [PHOTO] })).status, 200);
  assert.equal(log.sent.length, 2);
  assert.equal(log.sent[1].output_config, undefined);
  assert.equal(log.given, 0);
});
