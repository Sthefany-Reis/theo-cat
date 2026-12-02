'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { GeminiChat, describeError, MODELS } = require('../../src/gemini');
const { startMockGemini, VALID_KEY } = require('../mock-gemini');

async function setup(key = VALID_KEY) {
  const mock = await startMockGemini();
  const events = [];
  const chat = new GeminiChat({ keys: { key, hasKey: !!key }, baseURL: mock.base, emit: (e, p) => events.push([e, p]),
    weather: { geoBase: mock.base, forecastBase: mock.base } });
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
  assert.strictEqual(req.body.tools, undefined, 'asked plainly, as when Ask Theo worked: no Google Search (free keys don’t include it)');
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
  for (const [mode, re] of [['rate', /free limit for today is used up/], ['down', /busy or having trouble/]]) {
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
  assert.strictEqual(describeError(429, null).code, 'rate-other');
  assert.strictEqual(describeError(500, null).code, 'down');
  assert.strictEqual(describeError(404, null, 'x').code, 'model');
});

// Google's documented stream: a hidden "thought" step, then the answer, whose first words come
// with the step's start (a short answer can come entirely there).
const docStream = (startText, deltas) => [
  ['interaction.created', { interaction: { id: 'int_xyz', status: 'in_progress' }, event_type: 'interaction.created' }],
  ['step.start', { index: 0, step: { type: 'thought', signature: 'abc' }, event_type: 'step.start' }],
  ['step.stop', { index: 0, event_type: 'step.stop' }],
  ['step.start', { index: 1, step: { type: 'model_output', content: startText ? [{ type: 'text', text: startText }] : [] }, event_type: 'step.start' }],
  ...deltas.map(t => ['step.delta', { index: 1, delta: { type: 'text', text: t }, event_type: 'step.delta' }]),
  ['step.stop', { type: 'step.stop', index: 1, status: 'done' }],
  ['interaction.completed', { type: 'interaction.completed', interaction: { id: 'int_xyz', status: 'completed' } }],
].map(([e, d]) => `event: ${e}\ndata: ${JSON.stringify(d)}\n\n`).join('');

test('the first words that come with a step’s start are kept (and a whole short answer)', async () => {
  for (const [start, deltas, want] of [['Once upon', [' a time...'], 'Once upon a time...'], ['Hi! 🐾', [], 'Hi! 🐾']]) {
    const chat = new GeminiChat({ keys: { key: 'k', hasKey: true }, fetchImpl: async () => new Response(docStream(start, deltas), { status: 200 }) });
    const r = await chat.send('hello');
    assert.deepStrictEqual(r, { ok: true, stopped: false });
    assert.strictEqual(chat.view()[1].text, want);
    assert.strictEqual(chat.lastId, 'int_xyz');
  }
});

test('an answer that finishes with no words is reported, not shown as an empty bubble', async () => {
  const chat = new GeminiChat({ keys: { key: 'k', hasKey: true }, fetchImpl: async () => new Response(docStream('', []), { status: 200 }) });
  const r = await chat.send('hello');
  assert.strictEqual(r.ok, false);
  assert.ok(/empty answer/.test(r.message));
  assert.strictEqual(chat.view().length, 0);
});

test('a searched answer: the search itself stays hidden, the answer shows with its sources', async () => {
  const ev = (e, d) => `event: ${e}\ndata: ${JSON.stringify(Object.assign({ event_type: e }, d))}\n\n`;
  const stream = [
    ev('interaction.created', { interaction: { id: 'int_s' } }),
    ev('step.start', { index: 0, step: { type: 'google_search_call', content: [{ type: 'text', text: 'UEFA Euro 2024 winner' }] } }),
    ev('step.stop', { index: 0 }),
    ev('step.start', { index: 1, step: { type: 'google_search_result', content: [{ type: 'text', text: 'Spain won Euro 2024...' }] } }),
    ev('step.delta', { index: 1, delta: { type: 'text', text: 'more raw results' } }),
    ev('step.stop', { index: 1 }),
    ev('step.start', { index: 2, step: { type: 'model_output', content: [{ type: 'text', text: 'Spain won Euro 2024', annotations: [{ type: 'url_citation', url: 'https://www.aljazeera.com/euro', title: 'aljazeera.com' }] }] } }),
    ev('step.delta', { index: 2, delta: { type: 'text', text: ', beating England 2-1.' } }),
    ev('step.stop', { index: 2 }),
    ev('interaction.completed', { interaction: { id: 'int_s' } }),
  ].join('');
  const seen = [];
  const chat = new GeminiChat({ keys: { key: 'k', hasKey: true }, search: true, emit: () => seen.push(chat.view().at(-1)), fetchImpl: async () => new Response(stream, { status: 200 }) });
  const r = await chat.send('Who won Euro 2024?');
  assert.deepStrictEqual(r, { ok: true, stopped: false });
  const text = chat.view()[1].text;
  assert.ok(text.startsWith('Spain won Euro 2024, beating England 2-1.'), text);
  assert.ok(!/UEFA Euro 2024 winner|raw results/.test(text), 'the search query and raw results are not shown');
  assert.ok(text.includes('[aljazeera.com](https://www.aljazeera.com/euro)'), 'sources are listed');
  assert.ok(seen.some(m => m && m.searching), 'the window could say Theo is searching');
});

test('if this key can’t use Google Search, Theo answers without it (and stops asking for it)', async () => {
  const bodies = [];
  const chat = new GeminiChat({ keys: { key: 'k', hasKey: true }, search: true, fetchImpl: async (u, o) => {
    const b = JSON.parse(o.body); bodies.push(b);
    if (b.tools) return new Response(JSON.stringify({ error: { message: 'Tool google_search is not supported for this model.' } }), { status: 400 });
    return new Response(docStream('Hello!', []), { status: 200 });
  } });
  assert.deepStrictEqual(await chat.send('hi'), { ok: true, stopped: false });
  assert.strictEqual(chat.view()[1].text, 'Hello!');
  assert.deepStrictEqual(bodies.map(b => !!b.tools), [true, false]);
  await chat.send('again');
  assert.strictEqual(bodies.at(-1).tools, undefined);
});

test('“too many requests” is read properly: no free quota on a model, per minute, or for the day', async () => {
  const q429 = (message, quotaId, extra = []) => new Response(JSON.stringify({ error: { code: 429, message, status: 'RESOURCE_EXHAUSTED',
    details: [{ '@type': 'type.googleapis.com/google.rpc.QuotaFailure', violations: [{ quotaId, quotaValue: /limit: 0/.test(message) ? '0' : '15' }] }, ...extra] } }), { status: 429 });

  // the first model has no free quota for this key (limit: 0): Theo moves on to the next and answers
  let models = [];
  let chat = new GeminiChat({ keys: { key: 'k', hasKey: true }, fetchImpl: async (u, o) => {
    const b = JSON.parse(o.body); models.push(b.model);
    if (b.model === MODELS[0]) return q429(`Quota exceeded for metric: generate_content_free_tier_requests, limit: 0, model: ${b.model}`, 'GenerateRequestsPerDayPerProjectPerModel-FreeTier');
    return new Response(docStream('Hi there!', []), { status: 200 });
  } });
  assert.deepStrictEqual(await chat.send('hi'), { ok: true, stopped: false });
  assert.deepStrictEqual([...new Set(models)], [MODELS[0], MODELS[1]], 'tried without search, then the next model');

  // too many in a minute: no model change, a "try again in N seconds" message, not a daily limit
  models = [];
  chat = new GeminiChat({ keys: { key: 'k', hasKey: true }, fetchImpl: async (u, o) => {
    models.push(JSON.parse(o.body).model);
    return q429('Quota exceeded for metric: generate_content_free_tier_requests, limit: 15', 'GenerateRequestsPerMinutePerProjectPerModel-FreeTier',
      [{ '@type': 'type.googleapis.com/google.rpc.RetryInfo', retryDelay: '27s' }]);
  } });
  const m = await chat.send('hi');
  assert.strictEqual(m.code, 'rate-minute'); assert.ok(!m.daily);
  assert.match(m.message, /Try again in 27 seconds/);
  assert.deepStrictEqual(models, [MODELS[0]]);

  // the daily allowance is used up on every free model: only then is it "used up for today"
  models = [];
  chat = new GeminiChat({ keys: { key: 'k', hasKey: true }, fetchImpl: async (u, o) => {
    models.push(JSON.parse(o.body).model);
    return q429('Quota exceeded for metric: generate_content_free_tier_requests, limit: 250', 'GenerateRequestsPerDayPerProjectPerModel-FreeTier');
  } });
  const d = await chat.send('hi');
  assert.strictEqual(d.code, 'rate'); assert.strictEqual(d.daily, true);
  assert.deepStrictEqual([...new Set(models)], MODELS, 'every free model was tried first');
  assert.ok(!/Claude/.test(d.message), 'no mention of Claude any more');
});

test('an unexplained “too many”: answer without search first, then other models, and say what Google said', async () => {
  const sent = [];
  let chat = new GeminiChat({ keys: { key: 'k', hasKey: true }, search: true, weather: false, fetchImpl: async (u, o) => {
    const b = JSON.parse(o.body); sent.push([b.model, !!b.tools]);
    if (b.tools) return new Response(JSON.stringify({ error: { code: 429, message: 'Resource has been exhausted (e.g. check quota).', status: 'RESOURCE_EXHAUSTED' } }), { status: 429 });
    return new Response(docStream('Sunny in Nottingham.', []), { status: 200 });
  } });
  assert.deepStrictEqual(await chat.send('weather?'), { ok: true, stopped: false });
  assert.deepStrictEqual(sent, [[MODELS[0], true], [MODELS[0], false]], 'same model, without search');
  await chat.send('and Sunday?');
  assert.deepStrictEqual(sent.at(-1), [MODELS[0], false], 'search rests for a while instead of failing every time');

  const logs = [];
  chat = new GeminiChat({ keys: { key: 'k', hasKey: true }, log: (w, m) => logs.push(m), fetchImpl: async () =>
    new Response(JSON.stringify({ error: { code: 429, message: 'Something unusual happened.', status: 'RESOURCE_EXHAUSTED' } }), { status: 429 }) });
  const r = await chat.send('hi');
  assert.strictEqual(r.code, 'rate-other');
  assert.match(r.message, /Something unusual happened/);
  assert.ok(logs.length >= MODELS.length && logs.every(l => !/\bk\b.*key|x-goog-api-key/.test(l)), 'Google’s replies are logged, never the key');
});

test('what Google really sent: search not in the free plan, then the top model “in high demand”', async () => {
  // the exact replies from a real free key (from Theo's error log)
  const noSearch = { error: { message: 'You exceeded your current quota, please check your plan and billing details. For more information on this error, head to: https://aistudio.google.com/docs/rate-limits. To monitor your current usage, head to: https://ai.dev/rate-limit. ', code: 'too_many_requests' } };
  const busy = m => ({ error: { message: `${m} is currently experiencing high demand, spikes in demand are usually temporary. Please try again later.`, code: 'service_unavailable' } });
  const sent = [];
  const chat = new GeminiChat({ keys: { key: 'k', hasKey: true }, search: true, weather: false, fetchImpl: async (u, o) => {
    const b = JSON.parse(o.body); sent.push([b.model, !!b.tools]);
    if (b.tools) return new Response(JSON.stringify(noSearch), { status: 429 });
    if (b.model === MODELS[0]) return new Response(JSON.stringify(busy(b.model)), { status: 503 });
    return new Response(docStream('Cloudy, 9°C in Nottingham tomorrow.', []), { status: 200 });
  } });
  assert.deepStrictEqual(await chat.send('what is the weather like in nottingham tomorrow'), { ok: true, stopped: false });
  assert.deepStrictEqual(sent, [[MODELS[0], true], [MODELS[0], false], [MODELS[1], false]], 'without search, then the next model');
  await chat.send('and on Sunday?');
  assert.deepStrictEqual(sent.at(-1), [MODELS[1], false], 'the next question goes straight to the model that works, without search');
  assert.ok(chat.searchPausedUntil - Date.now() > 20 * 60 * 60 * 1000, 'no search in this plan: not tried again for a day');
  chat.modelUntil = 0;
  await chat.send('thanks');
  assert.strictEqual(sent.at(-1)[0], MODELS[1], 'busy model is tried again later… (here it is still busy, so the fallback answers)');
});

test('a weather question: Theo fetches the forecast from Open-Meteo and sends it with the question', async () => {
  const saved = [];
  const mock = await startMockGemini();
  const seen = [];
  const chat = new GeminiChat({ keys: { key: VALID_KEY, hasKey: true }, baseURL: mock.base,
    emit: () => { const m = chat.view().at(-1); if (m) seen.push(m.weather); },
    weather: { geoBase: mock.base, forecastBase: mock.base, onPlace: p => saved.push(p) } });
  mock.state.reply = 'Tomorrow in Nottingham: light rain, 2 to 9°C.';
  assert.deepStrictEqual(await chat.send('whats the weather tomorrow in nottingham?'), { ok: true, stopped: false });
  const geo = mock.state.requests.find(r => r.path.startsWith('/v1/search'));
  assert.match(geo.path, /name=nottingham/, 'only the place name is sent to find it');
  const fc = mock.state.requests.find(r => r.path.startsWith('/v1/forecast'));
  assert.match(fc.path, /latitude=52\.95&longitude=-1\.15/);
  const input = mock.state.requests.at(-1).body.input;
  assert.match(input, /^\[Weather check\]\nWeather for Nottingham, England, United Kingdom/);
  assert.match(input, /Wed 2 Dec \(today\): Overcast, 4°C to 9°C/);
  assert.match(input, /Thu 3 Dec \(tomorrow\): Light rain, 2°C to 9°C, chance of rain or snow 80%, 4\.2 mm, wind up to 31 km\/h \(19 mph\)/);
  assert.match(input, /\[\/Weather check\]\n\nwhats the weather tomorrow in nottingham\?$/);
  assert.match(mock.state.requests.at(-1).body.system_instruction, /\[Weather check\]/);
  const v = chat.view();
  assert.strictEqual(v[0].text, 'whats the weather tomorrow in nottingham?', 'the chat shows the question as typed');
  assert.match(v[1].text, /light rain[\s\S]*Weather data by\* \[Open-Meteo\.com\]\(https:\/\/open-meteo\.com\/\)/, 'Open-Meteo is credited');
  assert.ok(seen.includes(true), '“checking the weather” was shown while fetching');
  assert.deepStrictEqual(saved, ['Nottingham'], 'the place is remembered');

  // next time without a place: the remembered one
  await chat.send('will it rain this weekend?');
  assert.match(mock.state.requests.at(-1).body.input, /Weather for Nottingham/);
  await mock.close();
});

test('weather without a place, an unknown place, or Open-Meteo down: Gemini is told, and never guesses', async () => {
  const mock = await startMockGemini();
  const chat = new GeminiChat({ keys: { key: VALID_KEY, hasKey: true }, baseURL: mock.base, weather: { geoBase: mock.base, forecastBase: mock.base } });
  await chat.send('what is the weather like?');
  assert.match(mock.state.requests.at(-1).body.input, /didn’t say where[\s\S]*ask which town/);
  assert.ok(!mock.state.requests.some(r => r.path.startsWith('/v1/')), 'nothing fetched without a place');
  await chat.send('weather in Atlantisville tomorrow');
  assert.match(mock.state.requests.at(-1).body.input, /no place called “Atlantisville” was found/);
  mock.state.weather = 'down';
  await chat.send('is it raining in New York?');
  assert.match(mock.state.requests.at(-1).body.input, /couldn’t be reached/);
  assert.ok(!/Open-Meteo\.com\]/.test(chat.view().at(-1).text), 'no credit when no forecast was used');
  // and a question that isn't about the weather goes as it is
  await chat.send('explain photosynthesis simply');
  assert.strictEqual(mock.state.requests.at(-1).body.input, 'explain photosynthesis simply');
  await mock.close();
});

test('Stop while Theo is still checking the weather: nothing went to Google, so it isn’t counted', async () => {
  let chat;
  chat = new GeminiChat({ keys: { key: 'k', hasKey: true }, weather: {},
    fetchImpl: (u, o) => new Promise((res, rej) => { if (!/open-meteo/.test(u)) throw new Error('Google was asked'); o.signal.addEventListener('abort', () => rej(new Error('aborted'))); setTimeout(() => chat.stop(), 20); }) });
  const r = await chat.send('weather in Leeds tomorrow');
  assert.deepStrictEqual(r, { ok: true, stopped: true, notAsked: true });
});
