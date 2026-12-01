'use strict';
// Ask Theo: type a question, and Theo opens it in Claude (claude.ai) for your own account to answer.
const $ = id => document.getElementById(id);
const call = (channel, payload) => window.theo.invoke(channel, payload);
const input = $('input'), askBtn = $('ask'), msg = $('msg');

function show(text, kind) {
  msg.textContent = text;
  msg.className = 'msg ' + (kind || 'ok');
}
function refresh() {
  const n = input.value.trim().length;
  askBtn.disabled = n === 0;
  $('count').textContent = n ? `${n.toLocaleString('en-GB')} characters` : '';
}

let saveTimer = null;
input.addEventListener('input', () => {
  refresh();
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => call('chat:draft', input.value), 300);
});

async function ask() {
  if (!input.value.trim()) return;
  askBtn.disabled = true;
  const r = await call('chat:ask', input.value);
  if (!r || !r.ok) { show((r && r.message) || 'Couldn’t open Claude. Try again.', 'err'); refresh(); return; }
  input.value = '';
  refresh();
  show(r.prefilled
    ? 'Opened in Claude. If your question isn’t there, press Ctrl+V to paste it.'
    : 'That’s a long one, so Claude opened empty. Press Ctrl+V to paste your question.');
}

askBtn.onclick = ask;
input.addEventListener('keydown', e => {
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); ask(); }
});
$('close').onclick = () => call('window:close');
addEventListener('keydown', e => { if (e.key === 'Escape') call('window:close'); });

call('chat:init').then(s => {
  input.value = (s && s.draft) || '';
  refresh();
  input.focus();
});
