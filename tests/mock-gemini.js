'use strict';
// A local stand-in for Google's Gemini API (Interactions API), used by the tests so no real key or
// network is needed. Streams answers in the documented server-sent-event format and can imitate
// a wrong key, the free limit, an outage, a retired model and a slow answer (for Stop).
const http = require('http');

const VALID_KEY = 'AIza-test-valid-key';

function startMockGemini() {
  const state = {
    mode: 'ok',            // ok | slow | rate | down | badkey
    reply: 'Hello from the pretend Gemini!',
    retired: [],           // models that answer 404
    requests: [],          // [{ path, headers, body }]
  };
  let seq = 0;
  const srv = http.createServer((req, res) => {
    let raw = '';
    req.on('data', c => { raw += c; });
    req.on('end', async () => {
      const key = req.headers['x-goog-api-key'];
      let body = null; try { body = raw ? JSON.parse(raw) : null; } catch (e) { /* ignore */ }
      state.requests.push({ path: req.url, method: req.method, headers: req.headers, body });
      const json = (code, obj) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(obj)); };
      if (key !== VALID_KEY) {
        return json(400, { error: { code: 400, message: 'API key not valid. Please pass a valid API key.', status: 'INVALID_ARGUMENT', details: [{ reason: 'API_KEY_INVALID' }] } });
      }
      if (req.method === 'GET' && req.url.startsWith('/v1beta/models')) return json(200, { models: [{ name: 'models/gemini-4-hydrogen' }] });
      if (req.method === 'POST' && req.url.startsWith('/v1beta/interactions')) {
        if (state.retired.includes(body.model)) return json(404, { error: { code: 404, message: `models/${body.model} is not found`, status: 'NOT_FOUND' } });
        // what Google sends when today's free allowance for a model is used up
        if (state.mode === 'rate') return json(429, { error: { code: 429, message: 'You exceeded your current quota. Quota exceeded for metric: generativelanguage.googleapis.com/generate_content_free_tier_requests, limit: 250', status: 'RESOURCE_EXHAUSTED',
          details: [{ '@type': 'type.googleapis.com/google.rpc.QuotaFailure', violations: [{ quotaId: 'GenerateRequestsPerDayPerProjectPerModel-FreeTier', quotaValue: '250' }] }] } });
        if (state.mode === 'down') return json(503, { error: { code: 503, message: 'The model is overloaded.', status: 'UNAVAILABLE' } });
        const id = 'v1_test_' + ++seq;
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        const send = (ev, data) => res.write(`event: ${ev}\ndata: ${typeof data === 'string' ? data : JSON.stringify(data)}\n\n`);
        send('interaction.created', { interaction: { id, status: 'in_progress', object: 'interaction', model: body.model }, event_type: 'interaction.created' });
        send('step.start', { index: 0, step: { type: 'thought' }, event_type: 'step.start' });
        send('step.delta', { index: 0, delta: { signature: 'sig', type: 'thought_signature' }, event_type: 'step.delta' });
        send('step.stop', { index: 0, event_type: 'step.stop' });
        send('step.start', { index: 1, step: { type: 'model_output' }, event_type: 'step.start' });
        const words = state.reply.match(/\S+\s*|\s+/g) || [];
        for (const w of words) {
          if (res.destroyed) return;
          send('step.delta', { index: 1, delta: { text: w, type: 'text' }, event_type: 'step.delta' });
          if (state.mode === 'slow') await new Promise(r => setTimeout(r, 120));
        }
        send('step.stop', { index: 1, event_type: 'step.stop' });
        send('interaction.completed', { interaction: { id, status: 'completed', object: 'interaction', model: body.model }, event_type: 'interaction.completed' });
        send('done', '[DONE]');
        return res.end();
      }
      json(404, { error: { code: 404, message: 'unknown path' } });
    });
  });
  return new Promise(resolve => srv.listen(0, '127.0.0.1', () =>
    resolve({ state, base: `http://127.0.0.1:${srv.address().port}`, close: () => new Promise(r => srv.close(r)) })));
}

module.exports = { startMockGemini, VALID_KEY };
