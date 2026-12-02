'use strict';
// The focus timer card: time left, and Start / Pause / Resume / Skip break / Stop. The timer itself
// runs in the main process, so it keeps going when this card is closed.
const $ = id => document.getElementById(id);
const call = (ch, p) => window.theo.invoke(ch, p);

function render(v) {
  if (!v) return;
  const running = v.phase !== 'idle';
  $('clock').textContent = running ? v.clock : `${v.focusMinutes}:00`;
  $('phase').textContent = v.phase === 'focus' ? (v.paused ? '⏸ Focus (paused)' : '🎯 Focusing')
    : v.phase === 'break' ? (v.paused ? '⏸ Break (paused)' : '☕ Break') : 'Ready';
  $('card').dataset.phase = v.phase;
  $('fill').style.width = running && v.total ? `${Math.round(100 * (1 - v.msLeft / v.total))}%` : '0%';
  const done = v.done ? ` ${v.done} focus session${v.done === 1 ? '' : 's'} done today.` : '';
  $('note').textContent = v.phase === 'focus' ? 'Theo is napping beside you. He’ll wake you for your break.'
    : v.phase === 'break' ? 'Break time: stretch, have some water, rest your eyes.' + done
    : v.breakOver ? 'Break’s over. Ready for another round?' + done
    : 'Theo naps beside you while you focus, and wakes you for a break.' + done;
  $('start').textContent = v.breakOver ? 'Start another round' : 'Start focus';
  $('start').classList.toggle('hide', running);
  $('pause').classList.toggle('hide', !running || v.paused);
  $('resume').classList.toggle('hide', !running || !v.paused);
  $('skip').classList.toggle('hide', v.phase !== 'break');
  $('stop').classList.toggle('hide', !running);
  $('lengths').textContent = `${v.focusMinutes} min focus · ${v.breakMinutes} min break`;
}

$('start').onclick = async () => render(await call('focus:start'));
$('pause').onclick = async () => render(await call('focus:pause'));
$('resume').onclick = async () => render(await call('focus:resume'));
$('skip').onclick = async () => render(await call('focus:skip-break'));
$('stop').onclick = async () => render(await call('focus:stop'));
$('change').onclick = () => call('settings:open-focus-lengths');
$('close').onclick = () => call('window:close');
addEventListener('keydown', e => { if (e.key === 'Escape') call('window:close'); });
window.theo.on('focus:update', render);
call('focus:state').then(render);
