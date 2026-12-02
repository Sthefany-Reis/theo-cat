'use strict';
// The Reminders card: type "at 3pm submit the form" (or "in 20 minutes …", "tomorrow at 9 …"),
// see what's coming up, and remove any. Theo delivers them even when this card is closed.
const $ = id => document.getElementById(id);
const call = (ch, p) => window.theo.invoke(ch, p);

function render(v) {
  if (!v) return;
  const list = $('list');
  list.replaceChildren(...v.list.map(r => {
    const row = document.createElement('div');
    row.className = 'remind-item';
    row.dataset.t = 'remind-item';
    const when = document.createElement('span'); when.className = 'when'; when.textContent = r.when;
    const what = document.createElement('span'); what.className = 'what'; what.textContent = r.text; what.title = r.text;
    const x = document.createElement('button');
    x.className = 'icon'; x.textContent = '×'; x.title = 'Remove'; x.setAttribute('aria-label', 'Remove ' + r.text);
    x.dataset.t = 'remind-remove';
    x.onclick = async () => render(await call('remind:remove', r.id));
    const cal = document.createElement('button');
    cal.className = 'icon'; cal.textContent = '📅'; cal.title = 'Add to Google Calendar (so it reaches your phone too)';
    cal.setAttribute('aria-label', 'Add ' + r.text + ' to Google Calendar');
    cal.dataset.t = 'remind-calendar';
    cal.onclick = () => call('remind:calendar', r.id);
    row.append(when, what, cal, x);
    return row;
  }));
  if (!v.list.length) {
    const none = document.createElement('div');
    none.className = 'muted small'; none.dataset.t = 'remind-none';
    none.textContent = 'No reminders yet.';
    list.append(none);
  }
  $('count').textContent = v.list.length ? `${v.list.length} coming up` : '';
}

function say(text, kind) { $('msg').textContent = text; $('msg').className = 'msg small ' + (kind || 'muted'); }

async function add() {
  const text = $('text').value.trim();
  if (!text) { $('text').focus(); return; }
  const r = await call('remind:add', /^remind/i.test(text) ? text : 'remind me ' + text);
  render(r);
  if (r && r.ok) { $('text').value = ''; say(`⏰ Got it: ${r.added.when}, “${r.added.text}”.`, 'ok'); }
  else say((r && r.message) || 'That didn’t work. Try “at 3pm submit the form”.', 'err');
  $('text').focus();
}

$('add').onclick = add;
$('text').addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); add(); } });
$('close').onclick = () => call('window:close');
addEventListener('keydown', e => { if (e.key === 'Escape') call('window:close'); });
window.theo.on('remind:update', render);
call('remind:list').then(render);
$('text').focus();
