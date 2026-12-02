'use strict';
// Theo's own chat, answered by Google's Gemini API with the user's own free key (from Google AI
// Studio). Uses the Interactions API: one request per question, streamed back as server-sent
// events; follow-ups continue the same conversation through previous_interaction_id.
// Docs: https://ai.google.dev/gemini-api/docs/text-generation and /docs/streaming

const API = 'https://generativelanguage.googleapis.com';
const API_REVISION = '2026-05-20';
// Free-tier models, best first. If Google retires one (404), Theo moves on to the next.
const MODELS = ['gemini-4-hydrogen', 'gemini-3.8-flash', 'gemini-3.5-flash-lite'];
const MAX_TEXT = 100000;

const SYSTEM = [
  'You are Theo, a friendly cat who lives on the user’s desktop, answering in a small chat window.',
  'Be clear, warm and to the point. Use short paragraphs, lists or tables when they help, and put',
  'code in fenced code blocks with the language named. Adapt to what is asked: explain simply when',
  'asked to, give full detail when asked to.',
  'You have no web access in this chat: never claim to have looked anything up online, and say so',
  'if a question needs current information.',
].join(' ');

// Turns an API failure into a plain-English message (and a short code for the window).
function describeError(status, body, model) {
  const err = (body && body.error) || {};
  const text = String(err.message || '');
  const reasons = JSON.stringify(err.details || '');
  if (status === 400 && /API_KEY_INVALID|API key not valid/i.test(text + reasons)) {
    return { code: 'key', message: 'Gemini didn’t accept your API key. Check it in Ask Theo’s settings (⚙), or create a new one at Google AI Studio.' };
  }
  if (status === 401 || status === 403) {
    return { code: 'key', message: 'That key isn’t allowed to use Gemini. Check it in Ask Theo’s settings (⚙). Google’s free tier also isn’t offered in every country.' };
  }
  if (status === 404) return { code: 'model', message: `Google no longer offers ${model}.` };
  if (status === 429) {
    return { code: 'rate', message: 'Gemini’s free limit is used up for now. Wait a minute and try again (the daily limit resets the next day), or ask Claude instead.' };
  }
  if (status >= 500) return { code: 'down', message: 'Gemini is busy or having trouble right now. Try again in a moment.' };
  return { code: 'error', message: `Gemini couldn’t answer (${status}${text ? ': ' + text : ''}).` };
}

// Reads a server-sent events stream, calling onEvent(eventName, data) for each event.
async function readSSE(body, onEvent) {
  const reader = body.getReader();
  const dec = new TextDecoder();
  let buf = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true }).replace(/\r\n/g, '\n');
    let i;
    while ((i = buf.indexOf('\n\n')) >= 0) {
      const raw = buf.slice(0, i); buf = buf.slice(i + 2);
      let ev = 'message'; const data = [];
      for (const line of raw.split('\n')) {
        if (line.startsWith('event:')) ev = line.slice(6).trim();
        else if (line.startsWith('data:')) data.push(line.slice(5).replace(/^ /, ''));
      }
      if (data.length) onEvent(ev, data.join('\n'));
    }
  }
}

class GeminiChat {
  /**
   * @param {object} o
   * @param {{key:string, hasKey:boolean}} o.keys   where the user's key lives (see keystore.js)
   * @param {(event:'update'|'busy', payload?) => void} o.emit
   * @param {string} [o.baseURL]   tests point this at a local stand-in
   */
  constructor({ keys, emit, log, baseURL, fetchImpl }) {
    this.keys = keys;
    this.emit = emit || (() => {});
    this.log = log || (() => {});
    this.base = baseURL || API;
    this.fetch = fetchImpl || fetch;
    this.model = MODELS[0];
    this.messages = [];          // [{id, role:'user'|'assistant', text, status, error}]
    this.lastId = null;          // the last finished interaction, to continue the conversation
    this.active = null;          // the AbortController of the answer being streamed
    this.seq = 0;
  }

  get busy() { return !!this.active; }
  view() { return this.messages.map(m => ({ id: m.id, role: m.role, text: m.text, status: m.status, error: m.error || null })); }

  newChat() { this.stop(); this.messages = []; this.lastId = null; this.emit('update'); }

  // A question Theo answers himself (e.g. "remind me at 3pm to …"): shown in the chat like any
  // other, but nothing is sent to Google.
  note(question, answer) {
    this.messages.push(
      { id: 'm' + ++this.seq, role: 'user', text: String(question), status: 'done' },
      { id: 'm' + ++this.seq, role: 'assistant', text: String(answer), status: 'done', error: null },
    );
    this.emit('update');
  }
  stop() { if (this.active) this.active.abort(); }

  headers(key) {
    return { 'x-goog-api-key': key, 'Content-Type': 'application/json', 'Api-Revision': API_REVISION };
  }

  // Checks a key with a free, harmless request (listing the models).
  async validateKey(key) {
    try {
      const r = await this.fetch(`${this.base}/v1beta/models?pageSize=1`, { headers: this.headers(key) });
      if (r.ok) return { ok: true };
      let body = null; try { body = await r.json(); } catch (e) { /* not JSON */ }
      const d = describeError(r.status, body, this.model);
      return { ok: false, message: d.code === 'key' ? 'Google didn’t accept that key. Copy it again from Google AI Studio (it starts with “AIza”).' : d.message };
    } catch (e) {
      return { ok: false, message: 'Couldn’t reach Google to check the key. Check your internet connection and try again.' };
    }
  }

  /**
   * Sends one question and streams the answer into this.messages. Resolves when it's finished,
   * stopped or failed. If nothing arrived before a failure, the turn is undone and the question is
   * handed back (draft) so the window can put it back in the box.
   */
  async send(text) {
    const q = String(text || '').slice(0, MAX_TEXT).trim();
    if (!q) return { ok: false, code: 'empty', message: 'Type a question first.' };
    if (this.active) return { ok: false, code: 'busy', message: 'Theo is still answering. Press Stop or wait a moment.', draft: q };
    if (!this.keys.hasKey) return { ok: false, code: 'no-key', message: 'Add your free Gemini API key first.', draft: q };

    const user = { id: 'm' + ++this.seq, role: 'user', text: q, status: 'done' };
    const reply = { id: 'm' + ++this.seq, role: 'assistant', text: '', status: 'streaming', error: null };
    this.messages.push(user, reply);
    const ctrl = this.active = new AbortController();
    this.emit('update'); this.emit('busy', true);

    let fail = null;
    try {
      for (let attempt = 0; attempt < MODELS.length; attempt++) {
        const body = { model: this.model, input: q, stream: true, system_instruction: SYSTEM };
        if (this.lastId) body.previous_interaction_id = this.lastId;
        const r = await this.fetch(`${this.base}/v1beta/interactions?alt=sse`, {
          method: 'POST', headers: this.headers(this.keys.key), body: JSON.stringify(body), signal: ctrl.signal,
        });
        if (!r.ok) {
          let errBody = null; try { errBody = await r.json(); } catch (e) { /* not JSON */ }
          fail = describeError(r.status, errBody, this.model);
          if (fail.code === 'model' && MODELS.indexOf(this.model) < MODELS.length - 1) {   // retired: next model
            this.model = MODELS[MODELS.indexOf(this.model) + 1];
            this.lastId = null; fail = null; continue;
          }
          break;
        }
        let id = null, completed = false;
        await readSSE(r.body, (ev, data) => {
          if (data === '[DONE]') return;
          let d; try { d = JSON.parse(data); } catch (e) { return; }
          const type = d.event_type || ev;
          if (type === 'interaction.created' && d.interaction) id = d.interaction.id;
          else if (type === 'step.delta' && d.delta && d.delta.type === 'text' && d.delta.text) {
            reply.text += d.delta.text;
            this.emit('update');
          } else if (type === 'interaction.completed') completed = true;
          else if (type === 'error' || (type === 'interaction.status_update' && d.status === 'failed')) {
            fail = { code: 'error', message: 'Gemini stopped with an error: ' + ((d.error && d.error.message) || 'unknown') };
          }
        });
        if (!fail && (completed || reply.text)) { if (id) this.lastId = id; }
        else if (!fail) fail = { code: 'error', message: 'Gemini sent back an empty answer. Try asking again.' };
        break;
      }
    } catch (e) {
      if (ctrl.signal.aborted) fail = { code: 'stopped' };
      else { this.log('gemini', e); fail = { code: 'network', message: 'Couldn’t reach Gemini. Check your internet connection and try again.' }; }
    } finally {
      this.active = null;
    }

    if (!fail) reply.status = 'done';
    else if (fail.code === 'stopped') reply.status = 'stopped';
    else if (!reply.text) {
      this.messages = this.messages.filter(m => m !== user && m !== reply);   // undo the turn
      this.emit('update'); this.emit('busy', false);
      return Object.assign({ ok: false, draft: q }, fail);
    } else { reply.status = 'error'; reply.error = fail.message; }
    this.emit('update'); this.emit('busy', false);
    return fail && fail.code !== 'stopped' ? Object.assign({ ok: false, kept: true }, fail) : { ok: true, stopped: !!fail };
  }
}

module.exports = { GeminiChat, describeError, readSSE, MODELS, SYSTEM, API_REVISION };
