'use strict';
// "How to use Theo": shown the first time Theo starts, and from the menu.
const call = (channel, payload) => window.theo.invoke(channel, payload);
const done = () => call('help:done');
document.getElementById('done').onclick = done;
document.getElementById('close').onclick = done;
document.getElementById('askNow').onclick = () => call('help:ask');
addEventListener('keydown', e => { if (e.key === 'Escape') done(); });
document.getElementById('done').focus();
