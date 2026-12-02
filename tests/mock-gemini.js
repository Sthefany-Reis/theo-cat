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
    weather: 'ok',         // ok | down: the stand-in for Open-Meteo (places: Nottingham, New York)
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
      // Open-Meteo's geocoding and forecast (no key)
      if (req.url.startsWith('/v1/search') || req.url.startsWith('/v1/forecast') || req.url.startsWith('/v1/archive')) {
        if (state.weather === 'down') return json(503, { error: true, reason: 'down' });
        const u = new URL(req.url, 'http://x');
        if (u.pathname === '/v1/search') {
          const n = (u.searchParams.get('name') || '').toLowerCase();
          const places = {
            nottingham: { name: 'Nottingham', latitude: 52.95, longitude: -1.15, country: 'United Kingdom', country_code: 'GB', admin1: 'England' },
            'new york': { name: 'New York', latitude: 40.71, longitude: -74.01, country: 'United States', country_code: 'US', admin1: 'New York' },
          };
          return json(200, places[n] ? { results: [places[n]] } : { generationtime_ms: 0.1 });
        }
        if (u.pathname === '/v1/archive') {   // last year: a mild, damp month
          const s = new Date(u.searchParams.get('start_date') + 'T00:00Z'), e = new Date(u.searchParams.get('end_date') + 'T00:00Z');
          const time = [];
          for (const d = new Date(s); d <= e; d.setUTCDate(d.getUTCDate() + 1)) time.push(d.toISOString().slice(0, 10));
          return json(200, { daily: { time, temperature_2m_max: time.map((_, i) => 10 + (i % 3)), temperature_2m_min: time.map(() => 3),
            precipitation_sum: time.map((_, i) => (i % 2 ? 2 : 0)) } });
        }
        return json(200, {
          current: { time: '2026-12-02T14:00', temperature_2m: 7.4, apparent_temperature: 4.2, weather_code: 3, wind_speed_10m: 18, precipitation: 0 },
          daily: { time: ['2026-12-02', '2026-12-03'], weather_code: [3, 61], temperature_2m_max: [9, 8.6], temperature_2m_min: [3.8, 2.1],
            precipitation_probability_max: [10, 80], precipitation_sum: [0, 4.2], wind_speed_10m_max: [22, 31],
            sunrise: ['2026-12-02T07:51', '2026-12-03T07:52'], sunset: ['2026-12-02T15:54', '2026-12-03T15:53'] },
        });
      }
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
