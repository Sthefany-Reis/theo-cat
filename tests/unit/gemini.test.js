'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { GeminiChat, describeError, MODELS } = require('../../src/gemini');
const { startMockGemini, VALID_KEY } = require('../mock-gemini');

async function setup(key = VALID_KEY) {
  const mock = await startMockGemini();
  const events = [];
  const chat = new GeminiChat({ keys: { key, hasKey: !!key }, baseURL: mock.base, emit: (e, p) => events.push([e, p]) });
  return { mock, chat, events };
}

test('a question streams back an answer, sent the documented way', async () => {
  const { mock, chat, events } = await setup();
  mock.state.reply = 'A **pointer** stores an address.';
  const r = await chat.send('  What is a pointer?  ');
  assert.deepStrictEqual(r, { ok: true, stopped: false });
  const v = chat.view();
  assert.deepStrictEqual(v.map(m => [m.role, m.text, m.status]), [['user', 'What is a pointer?', 'done'], ['assistant', 'A **pointer** stores an address.', 'done']]);
  const req = mock.state.requests.at(-1);
  assert.strictEqual(req.path, '/v1beta/interactions?alt=sse');
  assert.strictEqual(req.headers['x-goog-api-key'], VALID_KEY);
  assert.strictEqual(req.headers['api-revision'], '2026-05-20');
  assert.strictEqual(req.body.model, MODELS[0]);
  assert.strictEqual(req.body.stream, true);
  assert.strictEqual(req.body.input, 'What is a pointer?');
  assert.ok(/no web access/.test(req.body.system_instruction));
  assert.ok(events.filter(e => e[0] === 'update').length > 3, 'the window is updated as words arrive');
  assert.deepStrictEqual(events.filter(e => e[0] === 'busy').map(e => e[1]), [true, false]);
  await mock.close();
});

test('a follow-up continues the same conversation; New chat starts afresh', async () => {
  const { mock, chat } = await setup();
  await chat.send('First');
  assert.strictEqual(mock.state.requests.at(-1).body.previous_interaction_id, undefined);
  await chat.send('Second');
  assert.strictEqual(mock.state.requests.at(-1).body.previous_interaction_id, 'v1_test_1');
  chat.newChat();
  assert.strictEqual(chat.view().length, 0);
  await chat.send('Third');
  assert.strictEqual(mock.state.requests.at(-1).body.previous_interaction_id, undefined);
  await mock.close();
});

test('the key is checked with a harmless request; a wrong key gets a clear message', async () => {
  const { mock, chat } = await setup();
  assert.deepStrictEqual(await chat.validateKey(VALID_KEY), { ok: true });
  const bad = await chat.validateKey('AIza-wrong');
  assert.strictEqual(bad.ok, false);
  assert.match(bad.message, /didn’t accept that key/);
  assert.strictEqual(mock.state.requests.at(-1).method, 'GET');
  await mock.close();
});

test('failures are explained, and the question is handed back', async () => {
  for (const [mode, re] of [['rate', /free limit is used up/], ['down', /busy or having trouble/]]) {
    const { mock, chat } = await setup();
    mock.state.mode = mode;
    const r = await chat.send('Hello?');
    assert.strictEqual(r.ok, false);
    assert.match(r.message, re);
    assert.strictEqual(r.draft, 'Hello?');
    assert.strictEqual(chat.view().length, 0, 'the turn is undone');
    await mock.close();
  }
  const { mock, chat } = await setup('AIza-wrong');
  const r = await chat.send('Hi');
  assert.strictEqual(r.code, 'key');
  await mock.close();
  const off = new GeminiChat({ keys: { key: VALID_KEY, hasKey: true }, baseURL: 'http://127.0.0.1:9' });
  const n = await off.send('Hi');
  assert.strictEqual(n.code, 'network');
});

test('no key: asks for one instead of sending', async () => {
  const { mock, chat } = await setup(null);
  const r = await chat.send('Hi');
  assert.strictEqual(r.code, 'no-key');
  assert.strictEqual(mock.state.requests.length, 0);
  await mock.close();
});

test('Stop ends the answer and keeps what arrived', async () => {
  const { mock, chat } = await setup();
  mock.state.mode = 'slow';
  mock.state.reply = 'one two three four five six seven eight nine ten eleven twelve';
  const p = chat.send('Count');
  await new Promise(r => setTimeout(r, 500));
  assert.strictEqual(chat.busy, true);
  chat.stop();
  const r = await p;
  assert.deepStrictEqual(r, { ok: true, stopped: true });
  const a = chat.view()[1];
  assert.strictEqual(a.status, 'stopped');
  assert.ok(a.text.length > 0 && a.text.length < mock.state.reply.length);
  assert.strictEqual(chat.busy, false);
  await mock.close();
});

test('if Google retires the model, Theo moves on to the next free one', async () => {
  const { mock, chat } = await setup();
  mock.state.retired = [MODELS[0]];
  const r = await chat.send('Hi');
  assert.strictEqual(r.ok, true);
  assert.strictEqual(mock.state.requests.at(-1).body.model, MODELS[1]);
  assert.strictEqual(chat.model, MODELS[1]);
  await mock.close();
});

test('error descriptions', () => {
  assert.strictEqual(describeError(403, null).code, 'key');
  assert.strictEqual(describeError(429, null).code, 'rate');
  assert.strictEqual(describeError(500, null).code, 'down');
  assert.strictEqual(describeError(404, null, 'x').code, 'model');
});
