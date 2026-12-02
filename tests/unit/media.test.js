'use strict';
const test = require('node:test');
const assert = require('node:assert');
const os = require('os');
const path = require('path');
const { EventEmitter } = require('events');
const { PassThrough } = require('stream');

// A PowerShell that can't run (blocked by security software): Theo must not start it again every
// few seconds, nor write a line to the error log every time.
test('the Spotify reader backs off when PowerShell keeps failing', async () => {
  const cp = require('child_process');
  const realSpawn = cp.spawn;
  let spawns = 0;
  cp.spawn = () => {
    spawns++;
    const p = new EventEmitter();
    p.stdin = new PassThrough(); p.stdout = new PassThrough(); p.stderr = new PassThrough();
    p.kill = () => {};
    setImmediate(() => { p.stderr.write('blocked'); p.emit('exit', 1); });
    return p;
  };
  delete require.cache[require.resolve('../../src/media')];
  try {
    const { WindowsMedia } = require('../../src/media');
    const logs = [];
    const m = new WindowsMedia({ dir: path.join(os.tmpdir(), 'theo-media-test'), log: (w, x) => logs.push(x) });
    const r = await m.state();
    assert.strictEqual(r.ok, false);
    for (let i = 0; i < 20; i++) assert.strictEqual((await m.state()).ok, false);
    assert.strictEqual(spawns, 1, 'not started again straight away');
    m.retryAt = 0; await m.state();           // later: tried again, and waits longer next time
    assert.strictEqual(spawns, 2);
    assert.ok(m.retryAt - Date.now() > 20000, 'a longer wait after the second failure');
    for (let i = 0; i < 6; i++) { m.retryAt = 0; await m.state(); }
    assert.ok(logs.length <= 3, 'only the first few failures are written to the error log');
    m.stop();
  } finally {
    cp.spawn = realSpawn;
    delete require.cache[require.resolve('../../src/media')];
  }
});

test('which website a browser is playing, from its window titles', () => {
  const { siteFor } = require('../../src/media');
  const b = (title, windows) => siteFor({ source: 'browser', title, windows });
  assert.strictEqual(b('Never Gonna Give You Up', ['Inbox - Gmail - Google Chrome', '(3) Rick Astley - Never Gonna Give You Up (Official Video) - YouTube - Google Chrome']), 'YouTube');
  assert.strictEqual(b('La Bachata', ['La Bachata • Manuel Turizo - Google Chrome']), 'Spotify');
  assert.strictEqual(b('Midnight City', ['Midnight City - YouTube Music - Microsoft Edge']), 'YouTube Music');
  assert.strictEqual(b('Song in a background tab', ['Inbox - Gmail - Google Chrome']), '', 'a background tab: unknown');
  assert.strictEqual(siteFor({ source: 'app', title: 'x', windows: ['x - YouTube'] }), '', 'the Spotify app is just the app');
});
