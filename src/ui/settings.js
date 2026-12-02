'use strict';
// Theo's settings, all in one place. Every change is applied and saved straight away (the same
// settings as in his right-click menu).
const $ = id => document.getElementById(id);
const call = (ch, p) => window.theo.invoke(ch, p);

function options(sel, list, label) {
  sel.replaceChildren(...list.map(v => {
    const o = document.createElement('option');
    o.value = typeof v === 'object' ? v.file : String(v);
    o.textContent = typeof v === 'object' ? v.name : label(v);
    return o;
  }));
}

function render(s) {
  if (!s) return;
  options($('size'), s.choices.sizes, v => v);
  options($('coat'), s.choices.coats);
  options($('focusMinutes'), s.choices.focusMinutes, v => `${v} minutes`);
  options($('breakMinutes'), s.choices.breakMinutes, v => `${v} minutes`);
  options($('breakNudge'), s.choices.breakNudge, v => v ? `every ${v} minutes` : 'Off');
  const v = s.values;
  for (const k of ['size', 'coat', 'restSide']) $(k).value = v[k];
  $('focusMinutes').value = String(v.focusMinutes);
  $('breakNudge').value = String(v.breakNudge);
  $('remCount').textContent = `(${s.reminders})`;
  $('taken').classList.toggle('hide', !(s.shortcutTaken && s.shortcutTaken.length));
  $('taken').firstElementChild.textContent = s.shortcutTaken && s.shortcutTaken.length ? `⚠ ${s.shortcutTaken.join(' and ')} ${s.shortcutTaken.length > 1 ? 'are' : 'is'} already used by another app, so ${s.shortcutTaken.length > 1 ? 'they don’t' : 'it doesn’t'} work for Theo.` : '';
  $('breakMinutes').value = String(v.breakMinutes);
  for (const k of ['chase', 'toy', 'startWithWindows', 'musicReacts', 'nowPlaying', 'quiet', 'shortcuts']) $(k).checked = !!v[k];
  $('nowPlaying').disabled = !v.musicReacts;
  $('keyState').textContent = s.hasKey ? 'Saved ✓ (encrypted on this computer)' : 'Not added yet';
  $('recentCount').textContent = `(${s.recentCount} saved)`;
  $('clearRecent').disabled = !s.recentCount;
  $('version').textContent = s.version;
}

function said(text) {
  $('msg').textContent = text;
  $('msg').className = 'msg ok';
  clearTimeout(said.t);
  said.t = setTimeout(() => $('msg').classList.add('hide'), 1800);
}

async function set(key, value) {
  const r = await call('settings:set', { key, value });
  render(r);
  said(r && r.ok ? 'Saved ✓' : 'That couldn’t be changed.');
}

for (const k of ['size', 'coat', 'restSide', 'focusMinutes', 'breakMinutes', 'breakNudge']) $(k).addEventListener('change', e => set(k, e.target.value));
for (const k of ['chase', 'toy', 'startWithWindows', 'musicReacts', 'nowPlaying', 'quiet', 'shortcuts']) $(k).addEventListener('change', e => set(k, e.target.checked));
$('openFocus').onclick = () => call('settings:open-focus');
$('openReminders').onclick = () => call('settings:open-reminders');
$('openAsk').onclick = () => call('settings:open-ask');
$('openHelp').onclick = () => call('settings:open-help');
$('clearRecent').onclick = async () => { await call('chat:clear-recent'); render(await call('settings:get')); said('Recent questions cleared ✓'); };
$('close').onclick = () => call('window:close');
addEventListener('keydown', e => { if (e.key === 'Escape') call('window:close'); });
// opened from the focus card's "Change…": jump to the focus timer settings
addEventListener('focus', async () => render(await call('settings:get')));
call('settings:get').then(s => {
  render(s);
  if (location.hash) { const el = document.querySelector(location.hash); if (el) el.scrollIntoView(); }
});
