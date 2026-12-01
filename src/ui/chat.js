'use strict';
// Ask Theo chat window. All AI calls happen in the main process; this page shows the
// conversation, streams replies in, and manages the draft and attachments.
// Model output is rendered with textContent only (see TheoMarkdown), never as HTML.

const $ = id => document.getElementById(id);
const MD = window.TheoMarkdown;

let messages = [];      // [{id, role, text, attachments, status, error}]
let chips = [];         // attachments waiting to be sent [{id, name, kind, notes, error}]
let busy = false;
let hasKey = false;
let renderQueued = false;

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
    else if (p.t === 'b') parent.append(el('strong', null, p.v));
    else if (p.t === 'i') parent.append(el('em', null, p.v));
    else if (p.t === 'a') {
      const a = el('a', null, p.v);
      a.title = p.href;
      a.onclick = e => { e.preventDefault(); call('open-link', p.href); };
      parent.append(a);
    }
  }
}

function copyButton(label, getText, cls) {
  const b = el('button', cls || 'b sm', label);
  b.dataset.t = 'copy';
  b.onclick = async () => {
    await call('clipboard:write', getText());
    const old = b.textContent;
    b.textContent = 'Copied ✓';
    setTimeout(() => { b.textContent = old; }, 1200);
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
      head.append(el('span', null, blk.lang || 'code'));
      const btn = copyButton('Copy', () => blk.code, ' ');
      btn.dataset.t = 'copy-code';
      head.append(btn);
      const pre = el('pre');
      pre.append(el('code', null, blk.code));
      box.append(head, pre);
      wrap.append(box);
    } else if (blk.type === 'heading') {
      const h = el('h' + Math.min(4, blk.level));
      renderInline(h, blk.inl);
      wrap.append(h);
    } else if (blk.type === 'list') {
      const l = el(blk.ordered ? 'ol' : 'ul');
      for (const it of blk.items) { const li = el('li'); renderInline(li, it); l.append(li); }
      wrap.append(l);
    } else if (blk.type === 'quote') {
      const q = el('blockquote');
      renderInline(q, blk.inl);
      wrap.append(q);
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
      const p = el('p');
      renderInline(p, blk.inl);
      wrap.append(p);
    }
  }
  return wrap;
}

function attachmentChip(a, removable) {
  const c = el('span', 'chip' + (a.error ? ' bad' : (a.notes && a.notes.length ? ' warn' : '')));
  c.dataset.t = removable ? 'chip' : 'sent-chip';
  c.title = a.error || (a.notes || []).join(' ') || a.name;
  c.append(el('span', 'n', (a.kind === 'pdf' ? '📕 ' : a.kind === 'docx' ? '📘 ' : a.kind === 'csv' ? '📊 ' : a.kind === 'code' ? '🧩 ' : '📄 ') + a.name));
  if (a.error) c.append(el('span', 'why', '— ' + a.error));
  else if (a.notes && a.notes.length) c.append(el('span', 'why', '— ' + a.notes[0]));
  if (removable) {
    const x = el('button', null, '×');
    x.title = 'Remove ' + a.name;
    x.setAttribute('aria-label', 'Remove ' + a.name);
    x.dataset.t = 'remove-chip';
    x.onclick = async () => { chips = chips.filter(k => k.id !== a.id); await call('chat:remove', a.id); renderChips(); };
    c.append(x);
  }
  return c;
}

function renderChips() {
  const box = $('chips');
  box.replaceChildren(...chips.map(a => attachmentChip(a, true)));
}

function renderMessage(m) {
  const row = el('div', 'm ' + m.role);
  row.dataset.t = 'msg-' + m.role;
  row.dataset.id = m.id;
  if (m.role === 'user') {
    if (m.attachments && m.attachments.length) {
      const att = el('div', 'att');
      for (const a of m.attachments) att.append(attachmentChip(a, false));
      row.append(att);
    }
    if (m.text) row.append(el('div', 'bubble', m.text));
    return row;
  }
  const bubble = el('div', 'bubble');
  bubble.dataset.t = 'answer';
  if (m.text) bubble.append(renderMarkdown(m.text));
  else if (m.status === 'streaming') {
    const t = el('span', 'thinking');
    t.dataset.t = 'thinking';
    t.append(el('i'), el('i'), el('i'), ' Theo is thinking…');
    bubble.append(t);
  } else bubble.append(el('span', 'muted', m.status === 'stopped' ? '(stopped before Theo answered)' : '(no answer)'));
  row.append(bubble);
  if (m.status === 'streaming' && m.text) {
    const t = el('span', 'thinking');
    t.append(el('i'), el('i'), el('i'));
    row.append(t);
  }
  if (m.status === 'stopped') { const n = el('div', 'note muted', 'Stopped. The answer above is incomplete.'); n.dataset.t = 'stopped'; row.append(n); }
  if (m.error) { const n = el('div', 'note err', m.error); n.dataset.t = 'msg-error'; row.append(n); }
  if (m.text && m.status !== 'streaming') {
    const tools = el('div', 'tools');
    tools.append(copyButton('Copy', () => m.text));
    row.append(tools);
  }
  return row;
}

function nearBottom() { const l = $('log'); return l.scrollHeight - l.scrollTop - l.clientHeight < 80; }

function renderLog() {
  const log = $('log');
  const stick = nearBottom();
  if (!messages.length) {
    const e = el('div', 'empty-state');
    e.append(el('div', 'big', '🐾'), el('div', null, 'Ask Theo anything: questions, writing, files or code.'));
    const ex = el('div', 'ex');
    for (const s of ['Explain C++ pointers as if I’m ten, then show me a small example.',
      'Make this cover letter sound more like me and keep it under 150 words:',
      'What does this error mean? ']) {
      const b = el('button', 'b', s);
      b.onclick = () => { $('input').value = s; $('input').focus(); saveDraft(); };
      ex.append(b);
    }
    e.append(ex);
    log.replaceChildren(e);
    return;
  }
  log.replaceChildren(...messages.map(renderMessage));
  if (stick) log.scrollTop = log.scrollHeight;
}

function queueRender() {
  if (renderQueued) return;
  renderQueued = true;
  requestAnimationFrame(() => { renderQueued = false; renderLog(); });
}

function setBusy(b) {
  busy = b;
  $('stop').classList.toggle('hide', !b);
  $('send').disabled = b;
  $('status').textContent = b ? '· thinking…' : '';
}

function banner(text) {
  const b = $('banner');
  if (!text) { b.classList.add('hide'); b.textContent = ''; return; }
  b.textContent = text;
  b.classList.remove('hide');
}

// ------------------------------------------------------------------ setup / settings
function showSetup(show, fromSettings) {
  $('setup').classList.toggle('hide', !show);
  for (const id of ['log', 'composer']) $(id).classList.toggle('hide', show);
  banner(null);
  $('cancelSetup').classList.toggle('hide', !(show && hasKey));
  $('removeKey').classList.toggle('hide', !(show && hasKey));
  $('setupMsg').classList.add('hide');
  if (show) { $('key').value = ''; setTimeout(() => $('key').focus(), 0); }
  else setTimeout(() => $('input').focus(), 0);
}

function setupMsg(text, ok) {
  const m = $('setupMsg');
  m.textContent = text;
  m.className = 'msg ' + (ok ? 'ok' : 'err');
}

$('saveKey').onclick = async () => {
  const key = $('key').value.trim();
  if (!key) return setupMsg('Paste your API key first.', false);
  $('saveKey').disabled = true;
  setupMsg('Checking the key with Anthropic…', true);
  const r = await call('ai:set-key', key);
  $('saveKey').disabled = false;
  if (!r || !r.ok) return setupMsg((r && r.message) || 'That key didn’t work.', false);
  hasKey = true;
  setupMsg('Saved ✓', true);
  setTimeout(() => showSetup(false), 500);
};
$('key').addEventListener('keydown', e => { if (e.key === 'Enter') $('saveKey').click(); });
$('removeKey').onclick = async () => {
  await call('ai:clear-key');
  hasKey = false;
  $('cancelSetup').classList.add('hide');
  $('removeKey').classList.add('hide');
  setupMsg('Removed. Theo won’t answer until you add a key again.', true);
};
$('cancelSetup').onclick = () => showSetup(false);
$('settings').onclick = () => showSetup($('setup').classList.contains('hide'), true);
$('consoleLink').onclick = e => { e.preventDefault(); call('open-link', 'https://console.anthropic.com/settings/keys'); };

// ------------------------------------------------------------------ sending
let draftTimer = null;
function saveDraft() {
  clearTimeout(draftTimer);
  draftTimer = setTimeout(() => call('chat:draft', $('input').value), 300);
}

async function send() {
  if (busy) return;
  const text = $('input').value;
  if (!text.trim() && !chips.length) return;
  if (!hasKey) { showSetup(true); return; }
  const sentChips = chips;
  banner(null);
  $('input').value = '';
  chips = [];
  renderChips();
  call('chat:draft', '');
  const r = await call('chat:send', { text, attachmentIds: sentChips.map(c => c.id) });
  if (r && !r.ok && !r.kept) {
    // nothing was sent: put the draft and the files back exactly as they were
    if (!$('input').value) $('input').value = (r.draft && r.draft.text) || text;
    if (!chips.length) chips = sentChips;
    renderChips();
    saveDraft();
    banner(r.message || 'Theo couldn’t send that.');
    if (r.code === 'no-key') hasKey = false;
  }
  $('input').focus();
}

$('input').addEventListener('keydown', e => {
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); send(); }
});
$('input').addEventListener('input', () => {
  saveDraft();
  const i = $('input');
  i.style.height = 'auto';
  i.style.height = Math.min(180, i.scrollHeight + 2) + 'px';
});
$('send').onclick = send;
$('stop').onclick = () => call('chat:stop');
$('newchat').onclick = async () => { await call('chat:new'); banner(null); $('input').focus(); };
$('close').onclick = () => call('window:close');
addEventListener('keydown', e => { if (e.key === 'Escape' && !busy) call('window:close'); });

// ------------------------------------------------------------------ attachments
function addChips(list) {
  for (const a of list || []) if (!chips.some(c => c.id === a.id)) chips.push(a);
  renderChips();
}
$('attach').onclick = async () => addChips(await call('chat:pick'));

let dragDepth = 0;
addEventListener('dragenter', e => { e.preventDefault(); dragDepth++; $('drop').classList.remove('hide'); });
addEventListener('dragleave', () => { if (--dragDepth <= 0) { dragDepth = 0; $('drop').classList.add('hide'); } });
addEventListener('dragover', e => e.preventDefault());
addEventListener('drop', async e => {
  e.preventDefault();
  dragDepth = 0;
  $('drop').classList.add('hide');
  const paths = [...e.dataTransfer.files].map(f => window.theo.pathForFile(f)).filter(Boolean);
  if (paths.length) addChips(await call('chat:attach', { paths }));
});

// ------------------------------------------------------------------ events from the main process
window.theo.on('chat:update', list => { messages = list; queueRender(); });
window.theo.on('chat:delta', ({ id, delta }) => {
  const m = messages.find(x => x.id === id);
  if (m) { m.text += delta; queueRender(); }
});
window.theo.on('chat:busy', b => setBusy(b));

(async () => {
  const s = await call('chat:init');
  hasKey = !!s.hasKey;
  messages = s.messages || [];
  chips = s.pending || [];
  $('input').value = s.draft || '';
  setBusy(!!s.busy);
  renderChips();
  renderLog();
  showSetup(!hasKey);
})();
