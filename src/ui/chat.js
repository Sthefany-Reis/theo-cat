'use strict';
// Ask Theo: type a question, and Theo opens it in Claude or ChatGPT (in Theo's window or the
// browser) for your own account to answer. Recent questions are listed so they can be asked again.
const $ = id => document.getElementById(id);
const call = (channel, payload) => window.theo.invoke(channel, payload);
const input = $('input'), askBtn = $('ask'), msg = $('msg');
const NAMES = { claude: ['Claude', 'Anthropic'], chatgpt: ['ChatGPT', 'OpenAI'] };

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
  const where = r.where === 'browser' ? 'your browser' : `Theo’s ${name} window`;
  show(r.prefilled
    ? `Opened in ${where}. If your question isn’t there, press Ctrl+V to paste it.`
    : `That’s a long one, so ${name} opened empty in ${where}. Press Ctrl+V to paste your question.`);
}

askBtn.onclick = ask;
input.addEventListener('keydown', e => {
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); ask(); }
});
for (const radio of document.querySelectorAll('input[name=where]')) {
  radio.addEventListener('change', () => { if (radio.checked) call('chat:where', radio.value); });
}
$('clearRecent').onclick = async () => showRecent(await call('chat:clear-recent'));
$('signOut').onclick = async () => { await call('ai:sign-out'); show('Signed out of Claude and ChatGPT in Theo’s windows.'); };
function showAssistant(id) {
  id = NAMES[id] ? id : 'claude';
  document.querySelector(`input[name=assistant][value=${id}]`).checked = true;
  askBtn.textContent = `Ask in ${NAMES[id][0]} ↗`;
  $('company').textContent = NAMES[id][1];
}
for (const radio of document.querySelectorAll('input[name=assistant]')) {
  radio.addEventListener('change', () => { if (radio.checked) { showAssistant(radio.value); call('chat:assistant', radio.value); } });
}
$('close').onclick = () => call('window:close');
addEventListener('keydown', e => { if (e.key === 'Escape') call('window:close'); });

function showWhere(askIn) {
  document.querySelector(`input[name=where][value=${askIn === 'browser' ? 'browser' : 'theo'}]`).checked = true;
}
// the choice can change elsewhere (e.g. "Open Claude in my browser" after Google sign-in)
addEventListener('focus', async () => { const s = await call('chat:init'); if (s) showWhere(s.askIn); });

call('chat:init').then(s => {
  s = s || {};
  input.value = s.draft || '';
  showWhere(s.askIn);
  showAssistant(s.assistant);
  showRecent(s.recent);
  refresh();
  input.focus();
});
