'use strict';
// Compact Music card: what's playing in the Spotify app, with play/pause, previous, next.
// Spotify keeps playing on its own; closing this card or chatting with Theo doesn't affect it.

const $ = id => document.getElementById(id);
let np = null;
let busy = false;

function cleanErr(e) { return String((e && e.message) || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, ''); }
async function call(ch, p) { try { return await window.theo.invoke(ch, p); } catch (e) { return { ok: false, message: cleanErr(e) }; } }

function render() {
  const ok = np && np.ok, running = ok && np.running, active = ok && np.active, playing = active && np.playing;
  let title, sub;
  if (!np) { title = 'Checking Spotify…'; sub = ''; }
  else if (!ok) { title = 'Can’t see what’s playing'; sub = np.message || ''; }
  else if (!running) { title = 'Spotify isn’t open'; sub = 'Play something in Spotify (app or website) or on YouTube.'; }
  else if (!active) { title = 'Nothing playing right now'; sub = 'Start something in Spotify or on YouTube.'; }
  else { title = np.title; sub = np.artist + (np.album ? ' · ' + np.album : ''); }
  $('track').textContent = title;
  $('artist').textContent = sub;
  $('sub').textContent = active ? (playing ? '▶ Playing' : '⏸ Paused') : 'Spotify · YouTube';
  // where it's playing: the Spotify app, or the website in a browser
  $('from').textContent = active ? (np.source === 'browser' ? (np.site ? `On ${np.site} in ${np.browser || 'your browser'}` : `Playing in ${np.browser || 'your browser'}`) : 'Playing in the Spotify app') : 'Spotify or YouTube';
  $('from').title = active && np.source === 'browser' && !np.site ? 'Playing in a tab Theo can’t see (Windows doesn’t say which site)' : '';
  $('play').textContent = playing ? '⏸' : '▶';
  $('play').title = playing ? 'Pause' : 'Play';
  $('play').disabled = !active;
  $('prev').disabled = !(active && np.canPrev);
  $('next').disabled = !(active && np.canNext);
}

async function poll() {
  if (busy) return;
  busy = true;
  const r = await call('media:state');
  busy = false;
  np = r;
  render();
}

async function control(action) {
  const r = await call('media:control', action);
  const m = $('msg');
  if (r && r.ok) { m.classList.add('hide'); }
  else { m.textContent = (r && r.message) || 'Spotify didn’t accept that.'; m.classList.remove('hide'); }
  setTimeout(poll, 350);
}

$('play').onclick = () => control('toggle');
$('prev').onclick = () => control('previous');
$('next').onclick = () => control('next');
$('open').onclick = () => call('media:open');
$('openWeb').onclick = () => call('media:open-web');
$('openYouTube').onclick = () => call('media:open-youtube');
$('close').onclick = () => call('window:close');
addEventListener('keydown', e => { if (e.key === 'Escape') call('window:close'); });

render();
poll();
setInterval(poll, 2500);
