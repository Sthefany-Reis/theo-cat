'use strict';
// A local stand-in for the Anthropic Messages API, used by the tests (never the real service).
// It streams Server-Sent Events in the same shape as the real API: a thinking block (with a
// signature, like Claude Opus 5.5 returns) followed by a text block. Modes imitate failures.

const http = require('http');

const VALID_KEY = 'sk-ant-test-valid';

function startMockAnthropic() {
  const state = {
    mode: 'ok',          // ok | slow | overloaded | rate | auth | down | refusal
    reply: null,         // text to stream next (string or (body) => string); default echoes the question
    requests: [],        // every POST /v1/messages: {url, headers, body}
    aborted: 0,          // streams the client closed early (Stop)
    sigCount: 0,
  };

  const json = (res, status, obj, headers = {}) => {
    res.writeHead(status, Object.assign({ 'content-type': 'application/json', 'request-id': 'req_mock', 'x-should-retry': 'false' }, headers));
    res.end(JSON.stringify(obj));
  };

  // the SDK sends the key as "Authorization: Bearer <key>" (older versions used x-api-key)
  const keyOf = req => req.headers['x-api-key'] || String(req.headers.authorization || '').replace(/^Bearer\s+/i, '');

  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', c => { body += c; });
    req.on('end', () => {
      const url = new URL(req.url, 'http://127.0.0.1');
      if (url.pathname === '/v1/models' && req.method === 'GET') {
        if (keyOf(req) !== VALID_KEY) return json(res, 401, { type: 'error', error: { type: 'authentication_error', message: 'invalid x-api-key' } });
        return json(res, 200, { data: [{ type: 'model', id: 'claude-opus-5-5', display_name: 'Claude Opus 5.5' }], has_more: false, first_id: 'claude-opus-5-5', last_id: 'claude-opus-5-5' });
      }
      if (url.pathname !== '/v1/messages' || req.method !== 'POST') return json(res, 404, { type: 'error', error: { type: 'not_found_error', message: 'not found' } });

      let parsed = null;
      try { parsed = JSON.parse(body); } catch (e) { /* recorded as null */ }
      state.requests.push({ url: req.url, headers: req.headers, body: parsed });

      if (state.mode === 'down') { req.socket.destroy(); return; }
      if (keyOf(req) !== VALID_KEY || state.mode === 'auth') return json(res, 401, { type: 'error', error: { type: 'authentication_error', message: 'invalid x-api-key' } });
      if (state.mode === 'overloaded') return json(res, 529, { type: 'error', error: { type: 'overloaded_error', message: 'Overloaded' } });
      if (state.mode === 'rate') return json(res, 429, { type: 'error', error: { type: 'rate_limit_error', message: 'Rate limited' } }, { 'retry-after': '20' });

      const lastUser = [...(parsed.messages || [])].reverse().find(m => m.role === 'user');
      const lastText = lastUser && Array.isArray(lastUser.content) ? (lastUser.content.filter(b => b.type === 'text').pop() || {}).text || '' : String((lastUser && lastUser.content) || '');
      const reply = typeof state.reply === 'function' ? state.reply(parsed) : (state.reply || `You said: ${lastText.slice(0, 60)}`);
      state.reply = null;
      const sig = 'sig-' + ++state.sigCount;
      const stop = state.mode === 'refusal' ? 'refusal' : 'end_turn';

      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', 'request-id': 'req_mock' });
      const events = [];
      const ev = (type, data) => events.push(`event: ${type}\ndata: ${JSON.stringify(Object.assign({ type }, data))}\n\n`);
      ev('message_start', { message: { id: 'msg_mock_' + state.sigCount, type: 'message', role: 'assistant', model: parsed.model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 10, output_tokens: 1 } } });
      ev('content_block_start', { index: 0, content_block: { type: 'thinking', thinking: '', signature: '' } });
      ev('content_block_delta', { index: 0, delta: { type: 'signature_delta', signature: sig } });
      ev('content_block_stop', { index: 0 });
      if (state.mode !== 'refusal') {
        ev('content_block_start', { index: 1, content_block: { type: 'text', text: '' } });
        const chunks = reply.match(/[\s\S]{1,12}/g) || [''];
        for (const c of chunks) ev('content_block_delta', { index: 1, delta: { type: 'text_delta', text: c } });
        ev('content_block_stop', { index: 1 });
      }
      ev('message_delta', { delta: { stop_reason: stop, stop_sequence: null }, usage: { output_tokens: 42 } });
      ev('message_stop', {});

      const delay = state.mode === 'slow' ? 150 : 0;
      let i = 0, closed = false;
      res.on('close', () => { if (i < events.length) { closed = true; state.aborted++; } });
      const pump = () => {
        if (closed) return;
        if (i >= events.length) { res.end(); return; }
        res.write(events[i++]);
        if (delay) setTimeout(pump, delay); else setImmediate(pump);
      };
      pump();
    });
  });

  return new Promise(resolve => server.listen(0, '127.0.0.1', () => {
    const base = `http://127.0.0.1:${server.address().port}`;
    resolve({ base, state, VALID_KEY, close: () => new Promise(r => { server.closeAllConnections && server.closeAllConnections(); server.close(r); }) });
  }));
}

module.exports = { startMockAnthropic, VALID_KEY };
