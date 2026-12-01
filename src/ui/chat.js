'use strict';
// Ask Theo: type a question, and Claude or Gemini answers it with your own account, right in this
// window under Theo's bar (the real site, shown by the main process) or in the browser.
// Recent questions can be asked again.
const $ = id => document.getElementById(id);
const call = (channel, payload) => window.theo.invoke(channel, payload);
const input = $('input'), askBtn = $('ask'), msg = $('msg');
const NAMES = { claude: ['Claude', 'Anthropic'], gemini: ['Gemini', 'Google'] };

function show(text, kind) {
  msg.textContent = text;
  msg.className = 'msg ' + (kind || 'ok');
}
function refresh() {
  askBtn.disabled = input.value.trim().length === 0;
}

function saveDraftSoon() {
  clearTimeout(saveDraftSoon.t);
  saveDraftSoon.t = setTimeout(() => call('chat:draft', input.value), 300);
}

function showRecent(list) {
  const box = $('recentList');
  box.textContent = '';
  for (const q of list || []) {
    const b = document.createElement('button');
    b.className = 'recent-item';
    b.dataset.t = 'recent-item';
    b.title = q;                                   // full question on hover
    b.textContent = q.replace(/\s+/g, ' ');        // one line; the CSS cuts it off with …
    b.onclick = () => { input.value = q; refresh(); saveDraftSoon(); input.focus(); };
    box.appendChild(b);
  }
  $('recentBox').classList.toggle('hide', !(list && list.length));
}

// ---- the two views: the question box ("ask"), or Claude's page under the bar ("site")
const bar = $('bar');
function reportBar() { call('chat:layout', Math.ceil(bar.getBoundingClientRect().height)); }
new ResizeObserver(reportBar).observe(bar);
function setMode(mode) {
  document.body.classList.toggle('site', mode === 'site');
  if (mode !== 'site') hint(null);
  reportBar();
  if (mode === 'ask') input.focus();
}
function hint(text) {
  $('hint').textContent = text || '';
  $('hint').classList.toggle('hide', !text);
  reportBar();
}
window.theo.on('chat:mode', setMode);
window.theo.on('chat:hint', hint);

input.addEventListener('input', () => { refresh(); saveDraftSoon(); });

async function ask() {
  if (!input.value.trim()) return;
  askBtn.disabled = true;
  const r = await call('chat:ask', input.value);
  if (r && r.recent) showRecent(r.recent);
  if (!r || !r.ok) { show((r && r.message) || 'Couldn’t open it. Try again.', 'err'); refresh(); return; }
  input.value = '';
  refresh();
  const name = r.assistant || 'Claude';
  if (r.where === 'theo') { show(''); msg.classList.add('hide'); return; }   // the answer shows right here
  show(r.prefilled
    ? `Opened ${name} in your browser. If your question isn’t there, press Ctrl+V to paste it.`
    : name === 'Gemini' ? 'Opened Gemini in your browser. Your question is copied: click its box and press Ctrl+V.'
    : `That’s a long one, so ${name} opened empty in your browser. Press Ctrl+V to paste your question.`);
}

askBtn.onclick = ask;
input.addEventListener('keydown', e => {
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); ask(); }
});
for (const radio of document.querySelectorAll('input[name=where]')) {
  radio.addEventListener('change', () => { if (radio.checked) call('chat:where', radio.value); });
}
$('clearRecent').onclick = async () => showRecent(await call('chat:clear-recent'));
$('signOut').onclick = async () => { await call('ai:sign-out'); setMode('ask'); show('Signed out of Claude in Theo.'); };
$('newQ').onclick = async () => { await call('chat:new-question'); setMode('ask'); };
$('siteBrowser').onclick = () => call('chat:site-in-browser');

function showAssistant(id) {
  id = NAMES[id] ? id : 'claude';
  document.querySelector(`input[name=assistant][value=${id}]`).checked = true;
  askBtn.textContent = 'Ask ' + NAMES[id][0];
  $('company').textContent = NAMES[id][1];
  $('signInClaude').classList.toggle('hide', id !== 'claude');
  $('signInGemini').classList.toggle('hide', id !== 'gemini');
}
for (const radio of document.querySelectorAll('input[name=assistant]')) {
  radio.addEventListener('change', () => { if (radio.checked) { showAssistant(radio.value); call('chat:assistant', radio.value); } });
}

$('close').onclick = () => call('window:close');
addEventListener('keydown', e => { if (e.key === 'Escape') call('window:close'); });

function showWhere(askIn) {
  document.querySelector(`input[name=where][value=${askIn === 'browser' ? 'browser' : 'theo'}]`).checked = true;
}

call('chat:init').then(s => {
  s = s || {};
  input.value = s.draft || '';
  showWhere(s.askIn);
  showAssistant(s.assistant);
  showRecent(s.recent);
  setMode(s.mode || 'ask');
  refresh();
});
