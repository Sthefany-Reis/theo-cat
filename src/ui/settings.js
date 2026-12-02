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
  const v = s.values;
  for (const k of ['size', 'coat', 'restSide']) $(k).value = v[k];
  for (const k of ['focusMinutes', 'breakNudge']) if (document.activeElement !== $(k)) $(k).value = String(v[k]);
  $('remCount').textContent = `(${s.reminders})`;
  $('taken').classList.toggle('hide', !(s.shortcutTaken && s.shortcutTaken.length));
  $('taken').firstElementChild.textContent = s.shortcutTaken && s.shortcutTaken.length ? `⚠ ${s.shortcutTaken.join(' and ')} ${s.shortcutTaken.length > 1 ? 'are' : 'is'} already used by another app, so ${s.shortcutTaken.length > 1 ? 'they don’t' : 'it doesn’t'} work for Theo.` : '';
  if (document.activeElement !== $('breakMinutes')) $('breakMinutes').value = String(v.breakMinutes);
  for (const k of ['chase', 'toy', 'startWithWindows', 'musicReacts', 'nowPlaying', 'quiet', 'shortcuts', 'sounds']) $(k).checked = !!v[k];
  $('nowPlaying').disabled = !v.musicReacts;
  $('keyState').textContent = s.hasKey ? 'Saved ✓ (encrypted on this computer)' : 'Not added yet';
  $('recentCount').textContent = `(${s.recentCount} saved)`;
  $('clearRecent').disabled = !s.recentCount;
  $('weatherPlace').textContent = s.weatherPlace ? `(${s.weatherPlace})` : '(none: ask “weather in …” once)';
  $('forgetPlace').disabled = !s.weatherPlace;
  $('version').textContent = s.version;
}

function said(text, problem) {
  $('msg').textContent = text;
  $('msg').className = problem ? 'msg err' : 'msg ok';
  clearTimeout(said.t);
  said.t = setTimeout(() => $('msg').classList.add('hide'), problem ? 4000 : 1800);
}

async function set(key, value) {
  const r = await call('settings:set', { key, value });
  render(r);
  const range = r && r.choices && r.choices.minutes && r.choices.minutes[key];
  if (r && r.ok) said('Saved ✓');
  else if (range) said(`Type a number of minutes from ${range[0]} to ${range[1]}.`, true);
  else said('That couldn’t be changed.', true);
}

for (const k of ['size', 'coat', 'restSide', 'focusMinutes', 'breakMinutes', 'breakNudge']) $(k).addEventListener('change', e => set(k, e.target.value));
for (const k of ['focusMinutes', 'breakMinutes', 'breakNudge']) $(k).addEventListener('keydown', e => { if (e.key === 'Enter') e.target.blur(); });
for (const k of ['chase', 'toy', 'startWithWindows', 'musicReacts', 'nowPlaying', 'quiet', 'shortcuts', 'sounds']) $(k).addEventListener('change', e => set(k, e.target.checked));
$('openFocus').onclick = () => call('settings:open-focus');
$('openReminders').onclick = () => call('settings:open-reminders');
$('openAsk').onclick = () => call('settings:open-ask');
$('openHelp').onclick = () => call('settings:open-help');
$('forgetPlace').onclick = async () => { await call('settings:forget-place'); render(await call('settings:get')); said('Weather place forgotten ✓'); };
$('clearRecent').onclick = async () => { await call('chat:clear-recent'); render(await call('settings:get')); said('Recent questions cleared ✓'); };
$('close').onclick = () => call('window:close');
addEventListener('keydown', e => { if (e.key === 'Escape') call('window:close'); });
// opened from the focus card's "Change…": jump to the focus timer settings
addEventListener('focus', async () => render(await call('settings:get')));
call('settings:get').then(s => {
  render(s);
  if (location.hash) { const el = document.querySelector(location.hash); if (el) el.scrollIntoView(); }
});
