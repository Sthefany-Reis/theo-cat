'use strict';
// Ask Theo: type a question, and Theo opens it in Claude (in Theo's Claude window or the browser)
// for your own account to answer. Recent questions are listed so they can be asked again.
const $ = id => document.getElementById(id);
const call = (channel, payload) => window.theo.invoke(channel, payload);
const input = $('input'), askBtn = $('ask'), msg = $('msg');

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
  if (!r || !r.ok) { show((r && r.message) || 'Couldn’t open Claude. Try again.', 'err'); refresh(); return; }
  input.value = '';
  refresh();
  const where = r.where === 'browser' ? 'your browser' : 'Theo’s Claude window';
  show(r.prefilled
    ? `Opened in ${where}. If your question isn’t there, press Ctrl+V to paste it.`
    : `That’s a long one, so Claude opened empty in ${where}. Press Ctrl+V to paste your question.`);
}

askBtn.onclick = ask;
input.addEventListener('keydown', e => {
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); ask(); }
});
for (const radio of document.querySelectorAll('input[name=where]')) {
  radio.addEventListener('change', () => { if (radio.checked) call('chat:where', radio.value); });
}
$('clearRecent').onclick = async () => showRecent(await call('chat:clear-recent'));
$('signOut').onclick = async () => { await call('claude:sign-out'); show('Signed out of Claude in Theo’s window.'); };
$('close').onclick = () => call('window:close');
addEventListener('keydown', e => { if (e.key === 'Escape') call('window:close'); });

call('chat:init').then(s => {
  s = s || {};
  input.value = s.draft || '';
  const radio = document.querySelector(`input[name=where][value=${s.askIn === 'browser' ? 'browser' : 'theo'}]`);
  radio.checked = true;
  showRecent(s.recent);
  refresh();
  input.focus();
});
