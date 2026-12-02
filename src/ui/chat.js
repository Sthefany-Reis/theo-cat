'use strict';
// Ask Theo: Theo's own chat. Questions are answered by Gemini with the user's own free API key (the
// calls happen in the main process); every answer appears right here. Without a key, the setup
// screen shows first. Answers are rendered with textContent only (see TheoMarkdown), never as HTML.
const $ = id => document.getElementById(id);
const MD = window.TheoMarkdown;
const input = $('input');

let messages = [];      // [{id, role, text, status, error}]
let recent = [];        // recent questions, newest first
let busy = false;
let hasKey = false;
let usage = null;       // { count, limitHit, resetAt, limitsPage }

function cleanErr(e) { return String((e && e.message) || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, ''); }
async function call(ch, p) { try { return await window.theo.invoke(ch, p); } catch (e) { return { ok: false, message: cleanErr(e) }; } }

function el(tag, cls, text) {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text != null) n.textContent = text;
  return n;
}

// ------------------------------------------------------------------ rendering
function renderInline(parent, parts) {
  for (const p of parts) {
    if (p.t === 'text') parent.append(p.v);
    else if (p.t === 'code') parent.append(el('code', 'inl', p.v));
    else if (p.t === 'b' || p.t === 'i' || p.t === 's') {
      const tag = { b: 'strong', i: 'em', s: 's' }[p.t];
      if (p.kids) { const n = el(tag); renderInline(n, p.kids); parent.append(n); } else parent.append(el(tag, null, p.v));
    }
    else if (p.t === 'a') {
      const a = el('a', null, p.v);
      a.title = p.href;
      a.onclick = e => { e.preventDefault(); call('open-link', p.href); };   // opens in the browser
      parent.append(a);
    }
  }
}

function copyButton(label, getText, cls, t) {
  const b = el('button', cls, label);
  b.dataset.t = t;
  b.onclick = async () => {
    await call('clipboard:write', getText());
    b.textContent = 'Copied ✓';
    setTimeout(() => { b.textContent = label; }, 1200);
  };
  return b;
}

function renderMarkdown(text) {
  const wrap = el('div', 'md');
  for (const blk of MD.parse(text)) {
    if (blk.type === 'code') {
      const box = el('div', 'codeblock');
      box.dataset.t = 'codeblock';
      const head = el('div', 'ch');
      head.append(el('span', null, blk.lang || 'code'), copyButton('Copy', () => blk.code, '', 'copy-code'));
      const pre = el('pre');
      pre.append(el('code', null, blk.code));
      box.append(head, pre);
      wrap.append(box);
    } else if (blk.type === 'heading') {
      const h = el('h' + Math.min(4, blk.level)); renderInline(h, blk.inl); wrap.append(h);
    } else if (blk.type === 'list') {
      const l = el(blk.ordered ? 'ol' : 'ul');
      let lastLi = null, sub = null;
      blk.items.forEach((it, k) => {
        const li = el('li'); renderInline(li, it);
        if (blk.depths && blk.depths[k] && lastLi) {          // a sub-point: a small list inside the point above
          if (!sub) { sub = el('ul'); lastLi.append(sub); }
          sub.append(li);
        } else { l.append(li); lastLi = li; sub = null; }
      });
      wrap.append(l);
    } else if (blk.type === 'quote') {
      const q = el('blockquote'); renderInline(q, blk.inl); wrap.append(q);
    } else if (blk.type === 'hr') {
      wrap.append(el('hr'));
    } else if (blk.type === 'table') {
      const t = el('table');
      const hr = el('tr');
      for (const c of blk.head) { const th = el('th'); renderInline(th, c); hr.append(th); }
      t.append(hr);
      for (const r of blk.rows) {
        const tr = el('tr');
        for (const c of r) { const td = el('td'); renderInline(td, c); tr.append(td); }
        t.append(tr);
      }
      wrap.append(t);
    } else {
      const p = el('p'); renderInline(p, blk.inl); wrap.append(p);
    }
  }
  return wrap;
}

function dots(label) {
  const t = el('span', 'thinking');
  t.dataset.t = 'thinking';
  t.append(el('i'), el('i'), el('i'));
  if (label) t.append(' ' + label);
  return t;
}

function renderMessage(m) {
  const row = el('div', 'm ' + m.role);
  row.dataset.t = 'msg-' + m.role;
  if (m.role === 'user') { row.append(el('div', 'bubble', m.text)); return row; }
  const bubble = el('div', 'bubble');
  bubble.dataset.t = 'answer';
  if (m.text) bubble.append(renderMarkdown(m.text));
  else if (m.status === 'streaming') bubble.append(dots(m.weather ? 'Theo is checking the weather…' : m.searching ? 'Theo is searching Google…' : 'Theo is thinking…'));
  else bubble.append(el('span', 'muted', m.status === 'stopped' ? '(stopped before Theo answered)' : '(no answer)'));
  if (m.status === 'streaming' && m.text) bubble.append(dots());
  row.append(bubble);
  if (m.status !== 'streaming' && m.text) {
    const tools = el('div', 'tools');
    tools.append(copyButton('Copy', () => m.text, 'b sm', 'copy'));
    row.append(tools);
  }
  if (m.status === 'stopped') { const n = el('div', 'note muted', 'Stopped.'); n.dataset.t = 'stopped'; row.append(n); }
  if (m.status === 'error') { const n = el('div', 'note err', m.error || 'Something went wrong.'); n.dataset.t = 'msg-error'; row.append(n); }
  return row;
}

function renderEmpty() {
  const box = el('div', 'empty-state');
  box.dataset.t = 'empty';
  box.append(el('div', 'big', '🐱'), el('h2', null, 'What would you like to know?'),
    el('div', null, 'Ask anything: explanations, writing help, code, ideas, or the weather (“will it rain tomorrow in Leeds?”). Follow-up questions keep the conversation going.'));
  if (recent.length) {
    const r = el('div', 'recent');
    r.dataset.t = 'recent';
    const head = el('div', 'recent-head');
    head.append(el('strong', null, 'Recent questions'));
    const clear = el('button', 'link', 'Clear');
    clear.dataset.t = 'clear-recent';
    clear.onclick = async () => { recent = await call('chat:clear-recent') || []; render(); };
    head.append(clear);
    r.append(head);
    for (const q of recent) {
      const b = el('button', 'recent-item', q.replace(/\s+/g, ' '));
      b.dataset.t = 'recent-item';
      b.title = q;
      b.onclick = () => { input.value = q; grow(); saveDraftSoon(); input.focus(); };
      r.append(b);
    }
    box.append(r);
  }
  return box;
}

// The gentle note under the box: today's questions and when the free daily limit resets.
function renderUsage() {
  const box = $('usage');
  if (!usage) return;
  const at = new Date(usage.resetAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  const text = usage.limitHit ? `Today’s free limit is used up · it resets at ${at}`
    : usage.count ? `${usage.count} question${usage.count === 1 ? '' : 's'} today · free limit resets at ${at}`
    : `Free Gemini key · limits reset daily at ${at}`;
  const link = el('button', 'link small', 'See my limits ↗');
  link.dataset.t = 'see-limits';
  link.title = 'Your exact free-tier limits, in Google AI Studio';
  link.onclick = () => call('open-limits');
  box.replaceChildren(text + ' · ', link);
  box.classList.toggle('warn', !!usage.limitHit);
}

function render() {
  renderUsage();
  const log = $('log');
  const nearBottom = log.scrollHeight - log.scrollTop - log.clientHeight < 80;
  log.replaceChildren(...(messages.length ? messages.map(renderMessage) : [renderEmpty()]));
  if (nearBottom || busy) log.scrollTop = log.scrollHeight;
  $('stop').classList.toggle('hide', !busy);
  $('send').classList.toggle('hide', busy);
  $('send').disabled = !input.value.trim();
}

// ------------------------------------------------------------------ the key / the chat
function showSetup(on, why) {
  document.body.classList.toggle('need-key', on);
  $('backToChat').classList.toggle('hide', !hasKey);
  $('removeKey').classList.toggle('hide', !hasKey);
  setupMsg(why || '', 'err');
  if (on) $('key').focus(); else input.focus();
}
function setupMsg(text, kind) {
  const m = $('setupMsg');
  m.textContent = text;
  m.className = 'msg ' + (kind || '') + (text ? '' : ' hide');
}
function banner(text) {
  $('banner').textContent = text || '';
  $('banner').classList.toggle('hide', !text);
}

$('studio').onclick = () => call('open-studio');
$('saveKey').onclick = async () => {
  const k = $('key').value.trim();
  $('saveKey').disabled = true;
  setupMsg('Checking the key with Google…', '');
  const r = await call('key:save', k);
  $('saveKey').disabled = false;
  if (!r || !r.ok) { setupMsg((r && r.message) || 'That key couldn’t be saved.', 'err'); return; }
  $('key').value = '';
  hasKey = true;
  banner('');
  showSetup(false);
  render();
};
$('key').addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); $('saveKey').click(); } });
$('backToChat').onclick = () => showSetup(false);
$('removeKey').onclick = async () => { await call('key:clear'); hasKey = false; showSetup(true); setupMsg('Your key was removed from this computer.', 'ok'); };
$('settings').onclick = () => showSetup(true);
$('newChat').onclick = async () => { await call('talk:new'); banner(''); input.focus(); };

// ------------------------------------------------------------------ asking
function grow() { input.style.height = 'auto'; input.style.height = Math.min(200, input.scrollHeight + 2) + 'px'; $('send').disabled = !input.value.trim(); }
function saveDraftSoon() { clearTimeout(saveDraftSoon.t); saveDraftSoon.t = setTimeout(() => call('chat:draft', input.value), 300); }
input.addEventListener('input', () => { grow(); saveDraftSoon(); });

async function send(ask) {
  let text = (typeof ask === 'string' ? ask : input.value).trim();
  if (!text || busy) return;
  if (!hasKey) { showSetup(true, 'Add your free Gemini API key to start asking.'); return; }
  banner('');
  input.value = ''; grow(); call('chat:draft', '');
  const r = await call('talk:send', text);
  if (r && r.recent) recent = r.recent;
  if (r && r.usage) usage = r.usage;
  if (r && !r.ok) {
    if (r.draft && !input.value.trim()) { input.value = r.draft; grow(); }   // put the question back
    if (r.code === 'no-key') { hasKey = false; showSetup(true, r.message); return; }
    banner(r.message || 'Theo couldn’t answer that. Try again.');
  }
  render();
}
$('send').onclick = () => send();
$('stop').onclick = () => call('talk:stop');
input.addEventListener('keydown', e => {
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); send(); }
});

window.theo.on('talk:update', v => { messages = v || []; render(); });
window.theo.on('talk:busy', b => { busy = !!b; render(); });

$('close').onclick = () => call('window:close');
addEventListener('keydown', e => { if (e.key === 'Escape') call('window:close'); });

call('chat:init').then(s => {
  s = s || {};
  hasKey = !!s.hasKey;
  messages = s.talk || [];
  recent = s.recent || [];
  busy = !!s.busy;
  usage = s.usage || null;
  input.value = s.draft || '';
  $('status').textContent = '· Gemini, your free key';
  grow();
  render();
  showSetup(!hasKey);
});
