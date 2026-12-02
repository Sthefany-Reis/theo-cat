'use strict';
// Theo's own chat, answered by Google's Gemini API with the user's own free key (from Google AI
// Studio). Uses the Interactions API: one request per question, streamed back as server-sent
// events; follow-ups continue the same conversation through previous_interaction_id.
// Docs: https://ai.google.dev/gemini-api/docs/text-generation and /docs/streaming

const { lookupWeather, isWeatherQuestion } = require('./weather');

const API = 'https://generativelanguage.googleapis.com';
const API_REVISION = '2026-05-20';
// Free-tier models, best first. If Google retires one (404), Theo moves on to the next.
const MODELS = ['gemini-4-hydrogen', 'gemini-3.8-flash', 'gemini-3.5-flash-lite'];
const MAX_TEXT = 100000;
const STALL_MS = 60000;   // no word from Google for this long mid-answer: give up

const SYSTEM = [
  'You are Theo, a friendly cat who lives on the user’s desktop, answering in a small chat window.',
  'Be clear, warm and to the point. Use short paragraphs, lists or tables when they help, and put',
  'code in fenced code blocks with the language named. Adapt to what is asked: explain simply when',
  'asked to, give full detail when asked to.',
  'You have no web access in this chat: never claim to have looked anything up online, and say so',
  'if a question needs current information.',
  'The one exception is the weather: when a message starts with a [Weather check] block, Theo fetched it',
  'just now from Open-Meteo. Answer weather questions from it (it is current and local), and follow',
  'what it says if it has no forecast. Ignore it if the question is not about the weather.',
].join(' ');
// Only when Google Search is switched on (free keys don't include it): what to say instead.
const SYSTEM_SEARCH = SYSTEM.replace(/You have no web access.*$/, 'You can search Google. Use it when a question needs current or specific facts you are not sure ' +
  'of (news, prices, opening times, recent releases, people, places); otherwise answer directly. Never invent facts: if a search finds nothing useful, say so.');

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
  if (status === 404 || (status === 400 && /model/i.test(text) && /not (found|supported)|unknown|invalid/i.test(text))) {
    return { code: 'model', message: `Google no longer offers ${model}.` };
  }
  if (status === 429) {
    // Google says "too many" for different reasons; its details say which (quota id, limit, retry delay)
    const all = text + ' ' + reasons;
    const wait = /"retryDelay"\s*:\s*"(\d+(?:\.\d+)?)s"/.exec(reasons);
    const secs = wait ? Math.ceil(Number(wait[1])) : 0;
    if (/limit:\s*0\b|"quotaValue"\s*:\s*"0"/i.test(all)) {
      return { code: 'quota-model', message: `Your key has no free quota for ${model}.` };      // try another model
    }
    if (/PerDay|per day|daily/i.test(all)) {
      return { code: 'rate', daily: true, message: 'Gemini’s free limit for today is used up. It resets at midnight Pacific time (see the note under the box).' };
    }
    if (/PerMinute|per minute/i.test(all) || secs) {
      return { code: 'rate-minute', retryIn: secs, message: `Too many questions in a short time for Gemini’s free tier. Try again in ${secs ? secs + ' seconds' : 'a minute'}.` };
    }
    // some other reason: say what Google said (shortened), so it can be understood
    const said = text.replace(/\s+/g, ' ').trim().slice(0, 220);
    return { code: 'rate-other', message: `Gemini said no for now${said ? `: “${said}${text.length > 220 ? '…' : ''}”` : '.'} Wait a minute and try again.` };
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
  constructor({ keys, emit, log, baseURL, fetchImpl, search, weather }) {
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
    // Google Search through Gemini: off. Google's free keys don't include it (it answers "check your
    // plan and billing"), and asking for it made every question fail. Questions go plainly, as they
    // always did when Ask Theo worked; the search code stays for a key whose plan has it.
    this.search = !!search;
    this.searchPausedUntil = 0;
    this.modelUntil = 0;         // when on a fallback model: until when to stay on it
    // Weather from Open-Meteo (see weather.js); false switches it off. { place, onPlace(name),
    // geoBase, forecastBase }: the place to use when a question doesn't name one, remembered.
    this.weather = weather === false ? null : Object.assign({}, weather);
  }

  get busy() { return !!this.active; }
  view() { return this.messages.map(m => ({ id: m.id, role: m.role, text: m.text, status: m.status, error: m.error || null, searching: !!m.searching, weather: !!m.weather })); }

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
    this.stalled = false;
    this.emit('update'); this.emit('busy', true);

    let fail = null;
    // after an hour on a fallback model, try the best one again
    if (this.model !== MODELS[0] && Date.now() >= this.modelUntil) { this.model = MODELS[0]; this.lastId = null; }
    try {
      // a weather question: fetch the forecast first, and send it to Gemini with the question
      let input = q, gotWeather = false;
      this.asked = false;          // has the question gone to Google yet? (Stop while checking the weather: no)
      if (this.weather && isWeatherQuestion(q)) {
        reply.weather = true; this.emit('update');
        const w = await lookupWeather(q, { fetchImpl: this.fetch, signal: ctrl.signal, savedPlace: this.weather.place,
          geoBase: this.weather.geoBase, forecastBase: this.weather.forecastBase, archiveBase: this.weather.archiveBase, country: this.weather.country });
        reply.weather = false;
        if (w) {
          input = `[Weather check]\n${w.context}\n[/Weather check]\n\n${q}`;
          gotWeather = w.ok;
          if (w.place && w.place !== this.weather.place) { this.weather.place = w.place; if (this.weather.onPlace) this.weather.onPlace(w.place); }
        }
        this.emit('update');
      }
      let useSearch = this.search && Date.now() >= this.searchPausedUntil;
      for (let attempt = 0; attempt < MODELS.length; attempt++) {
        const body = { model: this.model, input, stream: true, system_instruction: useSearch ? SYSTEM_SEARCH : SYSTEM };
        if (useSearch) body.tools = [{ type: 'google_search' }];
        if (this.lastId) body.previous_interaction_id = this.lastId;
        this.asked = true;
        const r = await this.fetch(`${this.base}/v1beta/interactions?alt=sse`, {
          method: 'POST', headers: this.headers(this.keys.key), body: JSON.stringify(body), signal: ctrl.signal,
        });
        if (!r.ok) {
          let errBody = null; try { errBody = await r.json(); } catch (e) { /* not JSON */ }
          fail = describeError(r.status, errBody, this.model);
          // keep Google's exact reply in Theo's error log (never the key), to see why if it keeps failing
          this.log('gemini', `${r.status} ${this.model}${useSearch ? ' +search' : ''}: ${JSON.stringify(errBody).slice(0, 2000)}`);
          const why = String((errBody && errBody.error && errBody.error.message) || '');
          if (useSearch && r.status === 400 && /google_search|tool|grounding|search/i.test(why)) {   // search not offered: answer without it
            this.search = useSearch = false; fail = null; attempt--; continue;
          }
          // "too many" with search on: Google Search has its own, smaller free allowance, so first
          // try the same question without it (unless Google simply said to wait a few seconds)
          if (useSearch && r.status === 429 && !(fail.code === 'rate-minute' && fail.retryIn)) {
            // and rest it: for a day if Google says this key's plan has no search at all, else an hour
            useSearch = false; this.searchPausedUntil = Date.now() + (/plan|billing/i.test(why) ? 24 : 1) * 60 * 60 * 1000;
            fail = null; attempt--; continue;
          }
          // retired, too busy ("high demand"), no free quota (left) on this model, or refused for
          // another reason: each free model has its own capacity and allowance, so try the next one
          const nextModel = fail.code === 'model' || fail.code === 'down' || fail.code === 'quota-model' || fail.code === 'rate-other' || (fail.code === 'rate' && fail.daily);
          if (nextModel && MODELS.indexOf(this.model) < MODELS.length - 1) {
            this.model = MODELS[MODELS.indexOf(this.model) + 1];
            this.modelUntil = Date.now() + 60 * 60 * 1000;   // stay on it for an hour
            this.lastId = null; fail = null; continue;
          }
          break;
        }
        let id = null, completed = false;
        const kinds = {};                 // step index -> step type: only the answer's own text is shown
        const sources = new Map();        // url -> title, from the answer's citations
        const cite = (o, depth = 0) => {  // collect url citations wherever they appear in an event
          if (!o || typeof o !== 'object' || depth > 6) return;
          if (Array.isArray(o)) { for (const x of o) cite(x, depth + 1); return; }
          const url = o.url || o.uri;
          if (typeof url === 'string' && /^https?:\/\//.test(url) && (o.type === 'url_citation' || o.title)) {
            if (!sources.has(url)) sources.set(url, String(o.title || new URL(url).hostname));
          }
          for (const k of Object.keys(o)) if (k !== 'text') cite(o[k], depth + 1);
        };
        // If Google goes quiet mid-answer, give up instead of waiting for ever.
        let quiet = null;
        const wake = () => { clearTimeout(quiet); quiet = setTimeout(() => { this.stalled = true; ctrl.abort(); }, STALL_MS); };
        wake();
        try {
          await readSSE(r.body, (ev, data) => {
            wake();
            if (data === '[DONE]') return;
            let d; try { d = JSON.parse(data); } catch (e) { return; }
            const type = d.event_type || d.type || ev;
            if (type === 'interaction.created' && d.interaction) id = d.interaction.id;
            else if (type === 'step.start' && d.step) {
              kinds[d.index] = d.step.type;
              if (d.step.type === 'google_search_call') { reply.searching = true; this.emit('update'); }
              if (d.step.type === 'model_output' && Array.isArray(d.step.content)) {
                // the first words of an answer (sometimes all of a short one) come with the step's start
                const t = d.step.content.filter(p => p && p.type === 'text' && p.text).map(p => p.text).join('');
                cite(d.step.content);
                if (t) { reply.text += t; reply.searching = false; this.emit('update'); }
              }
            } else if (type === 'step.delta' && d.delta && (kinds[d.index] || 'model_output') === 'model_output') {
              cite(d.delta);
              if (d.delta.type === 'text' && d.delta.text) { reply.text += d.delta.text; reply.searching = false; this.emit('update'); }
            } else if (type === 'step.stop' && (kinds[d.index] || '') === 'model_output') cite(d);
            else if (type === 'interaction.completed') {
              completed = true;
              if (!id && d.interaction && d.interaction.id) id = d.interaction.id;
            } else if (type === 'error' || type === 'interaction.failed' || (type === 'interaction.status_update' && d.status === 'failed')) {
              fail = { code: 'error', message: 'Gemini stopped with an error: ' + ((d.error && d.error.message) || 'unknown') };
            }
          });
        } finally { clearTimeout(quiet); }
        reply.searching = false;
        if (!fail && reply.text && sources.size) {   // where a searched answer came from
          const list = [...sources].slice(0, 5).map(([u, t]) => `[${t.replace(/[\[\]]/g, '')}](${u})`).join(' · ');
          reply.text += `\n\n🔎 *Sources:* ${list}`;
        }
        if (!fail && reply.text && gotWeather) reply.text += '\n\n🌦 *Weather data by* [Open-Meteo.com](https://open-meteo.com/)';
        if (!fail && reply.text) { if (id) this.lastId = id; }
        else if (!fail) fail = { code: 'error', message: 'Gemini sent back an empty answer. Try asking again.' };
        break;
      }
    } catch (e) {
      if (this.stalled) fail = { code: 'slow', message: 'Gemini stopped answering. Try asking again.' };
      else if (ctrl.signal.aborted) fail = { code: 'stopped' };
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
    if (fail && fail.code === 'stopped' && !this.asked) return { ok: true, stopped: true, notAsked: true };
    return fail && fail.code !== 'stopped' ? Object.assign({ ok: false, kept: true }, fail) : { ok: true, stopped: !!fail };
  }
}

module.exports = { GeminiChat, describeError, readSSE, MODELS, SYSTEM, API_REVISION };
