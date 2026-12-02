'use strict';
// End-to-end tests: launch the real app (Electron), use the real menu actions, Music card and
// Ask Theo window (click, type, Enter), and check what happens.
//
//   npm run test:e2e            (screenshots go to tests/output/)
//
// Safety: THEO_TEST=1 with its own temporary data folder; links are recorded, not opened;
// Spotify is a pretend player (THEO_MEDIA_MOCK=1); Google's Gemini API is a local stand-in
// (tests/mock-gemini.js, THEO_GEMINI_API). No real music, browser, key or AI service is touched.

const fs = require('fs');
const os = require('os');
const path = require('path');
const { _electron: electron } = require('playwright-core');
const { startMockGemini, VALID_KEY: VALID_GEMINI_KEY } = require('./mock-gemini');

const ROOT = path.join(__dirname, '..');
const OUT = process.env.THEO_SHOTS || path.join(__dirname, 'output');
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'theo-e2e-'));
const sleep = ms => new Promise(r => setTimeout(r, ms));

let passed = 0, failed = 0;
const results = [];
const live = new Set();

function check(cond, label) {
  results.push((cond ? 'PASS ' : 'FAIL ') + label);
  console.log((cond ? '  ✓ ' : '  ✗ ') + label);
  cond ? passed++ : failed++;
  // on GitHub Actions, also report a failure as an annotation (visible on the run page and API)
  if (!cond && process.env.GITHUB_ACTIONS) console.log(`::error title=E2E check failed::${label.replace(/\r?\n/g, ' ')}`);
  return cond;
}
async function waitFor(fn, ms = 8000, label = 'condition') {
  const end = Date.now() + ms;
  let last;
  while (Date.now() < end) { try { last = await fn(); if (last) return last; } catch (e) { last = e; } await sleep(100); }
  throw new Error('Timed out waiting for ' + label + (last instanceof Error ? ': ' + last.message : ''));
}
async function checkWait(fn, label, ms = 5000) {
  try { await waitFor(fn, ms, label); return check(true, label); }
  catch (e) { return check(false, label + ' — ' + e.message); }
}

async function launch(extraEnv = {}) {
  const extra = (process.env.ELECTRON_EXTRA_LAUNCH_ARGS || '').split(/\s+/).filter(Boolean);
  const app = await electron.launch({
    args: [...extra, ROOT], cwd: ROOT, timeout: 30000,
    env: Object.assign({}, process.env, {
      THEO_TEST: '1', THEO_USER_DATA: DATA, THEO_MEDIA_MOCK: '1',
    }, extraEnv),
  });
  live.add(app);
  app.on('close', () => live.delete(app));
  await waitFor(() => app.evaluate(() => !!global.__theo), 20000, 'app start');
  return app;
}
const main = (app, fn, arg) => app.evaluate(fn, arg);
const menu = (app, labels) => main(app, (_e, l) => global.__theo.clickMenu(l), labels);
// a setting changed the way the Settings window does it
const setting = (app, key, value) => main(app, (_e, kv) => global.__theo.handlers['settings:set']({ key: kv[0], value: kv[1] }).ok, [key, value]);
// A picture of the desktop around Theo and his toy (from his overlay window).
async function catShot(app, name) {
  const g = await main(app, ({ screen }) => {
    const c = global.__theo.cat, t = global.__theo.toy, b = c.windowBox(), a = screen.getPrimaryDisplay().workArea;
    const x0 = Math.min(b.x, t.x - 30), x1 = Math.max(b.x + b.w, t.x + 30);
    return { x: Math.max(0, Math.round(x0 - a.x - 20)), y: Math.max(0, Math.round(b.y - a.y - 10)), w: Math.round(x1 - x0 + 40), h: Math.round(b.h + 20) };
  });
  const ov = app.windows().find(w => w.url().includes('renderer'));
  if (ov) await ov.screenshot({ path: path.join(OUT, name + '.png'), clip: { x: g.x, y: g.y, width: g.w, height: g.h } }).catch(() => {});
}
const shot = (page, name) => page.screenshot({ path: path.join(OUT, name + '.png') }).catch(() => {});

async function win(app, file, selector) {
  const page = await waitFor(() => app.windows().find(w => !w.isClosed() && w.url().includes(file)), 8000, file);
  await page.waitForSelector(selector || 'body', { timeout: 8000 });
  return page;
}

// ===================================================================================== flows
async function petFlow() {
  console.log('\n1. The original cat: pet controls and menus (older data kept)');
  // settings + data from older versions (when the app was "Tabby") must survive
  fs.writeFileSync(path.join(DATA, 'settings.json'), JSON.stringify({ size: 'Medium', coat: 'Classic-Tabby.json', chase: true, noteHotkey: 'CommandOrControl+Alt+N', spotifyClientId: 'keep-me' }));
  fs.writeFileSync(path.join(DATA, 'data.json'), JSON.stringify({ version: 1, reminders: [{ id: 'r1', title: 'old reminder' }], deadlines: [], workspaces: [], notes: [] }));
  const app = await launch();

  // first start after installing: "How to use Theo" opens by itself
  const hp = await win(app, 'welcome.html', '[data-t=help]');
  const helpText = await hp.textContent('[data-t=help]');
  check(['My menu', 'My toy', 'My resting spot', 'Ask Theo', 'Gemini', 'free API key', 'Music', 'Right-click me'].every(t => helpText.includes(t)),
    'first start: “How to use Theo” opens, covering the menu, toy, resting spot, Ask Theo and Music');
  await shot(hp, '00-how-to-use');
  await hp.click('[data-t=done]').catch(() => {});
  await checkWait(async () => !(await main(app, () => !!global.__theo.helpWin())) && (await main(app, ({ app: a }) => global.__theo.settings().welcomeShown === a.getVersion())), '“Got it!” closes it and it won’t open by itself again (until the next update)');
  await menu(app, ['How to use Theo']);
  const hp2 = await win(app, 'welcome.html', '[data-t=help]');
  check(await hp2.isVisible('[data-t=open-ask]'), 'it can be opened again from the menu (How to use Theo…)');
  await hp2.click('[data-t=open-ask]');
  await checkWait(async () => main(app, () => !!global.__theo.chatWin()), '“Try Ask Theo” opens Ask Theo');
  await main(app, () => { global.__theo.chatWin().close(); global.__theo.helpWin() && global.__theo.helpWin().close(); });

  check((await main(app, () => global.__theo.settings().coat)) === 'Classic-Theo.json', 'a coat chosen in Tabby carries over to its new name (Classic Theo)');
  const labels = await main(app, () => global.__theo.menuLabels());
  const coatNames = await main(app, () => global.__theo.handlers['settings:get']().choices.coats.map(c => c.name));
  check(coatNames.join(',') === 'Classic Theo,Theo Clear' && !labels.some(l => /tabby/i.test(l)), 'the coats are called Classic Theo and Theo Clear, no "Tabby" anywhere');

  // the right-click menu on Theo closes when you click elsewhere (his overlay takes focus only while it's open)
  const overlay = await waitFor(() => app.windows().find(w => w.url().includes('renderer')), 8000, 'overlay page');
  check(!(await main(app, () => global.__theo.overlaysFocusable())), 'Theo never takes focus normally');
  await overlay.evaluate(() => window.theoOverlay.mouse('menu'));
  await checkWait(() => main(app, () => global.__theo.catMenuOpen() && global.__theo.overlaysFocusable()), 'right-clicking Theo opens his menu, ready to close on an outside click');
  await main(app, () => global.__theo.closeCatMenu());
  await checkWait(async () => !(await main(app, () => global.__theo.catMenuOpen() || global.__theo.overlaysFocusable())), 'once the menu closes, Theo goes back to never taking focus');
  check(labels.indexOf('\u{1F4AC} Ask Theo…') === 2 && labels.indexOf('\u{1F3B5} Music…') === 3,
    'Ask Theo and Music are at the top of the right-click / tray menu');
  check(['Call Theo here', "Let's play!", 'Time for a nap', '🤫 Quiet mode', 'Hide Theo', '⚙ Settings…', 'Say goodbye (quit)'].every(l => labels.includes(l)),
    'the menu has the everyday things');
  check(!['Coat', 'Size', 'Chase my cursor', '🧶 Toy', 'Resting spot', 'Start with Windows'].some(l => labels.includes(l)) && labels.length <= 20,
    '…and is short: size, coat, chase, toy, resting spot and Start with Windows live in Settings');

  await menu(app, ['Call Theo here']);
  check((await main(app, () => global.__theo.cat.state)) === 'Airborne', 'Call Theo here: he drops in at the cursor');
  await sleep(1500);
  // a chase ends by itself when the mouse is still (original behaviour), so read it straight after the click
  check((await main(app, () => { global.__theo.clickMenu(["Let's play!"]); return global.__theo.cat.state; })) === 'Chase', "Let's play!: he starts chasing");
  await menu(app, ['Time for a nap']);
  check((await main(app, () => global.__theo.cat.state)) === 'LieDown', 'Time for a nap: he lies down');
  await setting(app, 'size', 'Large');
  check((await main(app, () => global.__theo.cat.scale)) === 0.8 && (await main(app, () => global.__theo.settings().size)) === 'Large', 'Size → Large');
  await setting(app, 'size', 'Medium');
  await setting(app, 'chase', false);
  check((await main(app, () => global.__theo.settings().chase)) === false && !(await main(app, () => global.__theo.cat.chaseEnabled)), 'Chase my cursor can be switched off');
  await setting(app, 'chase', true);
  const coatBefore = await main(app, () => global.__theo.settings().coat);
  await setting(app, 'coat', coatBefore === 'Theo-Clear.json' ? 'Classic-Theo.json' : 'Theo-Clear.json');
  check((await main(app, () => global.__theo.settings().coat)) !== coatBefore, 'changing coat changes his coat');
  await setting(app, 'coat', coatBefore);
  await menu(app, ['Hide Theo']);
  check(!(await main(app, () => global.__theo.overlaysVisible())), 'Hide Theo hides him');
  await menu(app, ['Hide Theo']);
  await checkWait(() => main(app, () => global.__theo.overlaysVisible()), '…and shows him again');
  // opening Theo again while he's running (e.g. from the Start menu) brings him back, even when hidden
  await menu(app, ['Hide Theo']);
  await main(app, () => global.__theo.callBack());
  check(await main(app, () => global.__theo.overlaysVisible() && global.__theo.cat.state === 'Airborne'), 'opening Theo again while he’s running brings him back into view (even if hidden)');

  // the toy: a ball of yarn beside him, which can be switched off and on
  // (Theo may have wandered off during the steps above, so check the toy itself, not how far he is)
  const toyNow = await main(app, () => { const t = global.__theo.toy; return { on: t.enabled, x: t.x, onGround: Math.abs(t.y - (t.groundAt(t.x) - t.r)) < 2 }; });
  check(toyNow.on && toyNow.onGround, 'his toy sits on the taskbar');
  await main(app, () => { global.__theo.toy.kick(600, -300); });
  await checkWait(async () => (await main(app, () => global.__theo.toy.speed)) === 0 &&
    (await main(app, () => global.__theo.toy.x)) !== toyNow.x, 'the toy rolls when batted and comes to rest');
  const tb = await main(app, ({ screen }) => ({ x: global.__theo.toy.x, y: global.__theo.toy.y, r: global.__theo.toy.r, a: screen.getPrimaryDisplay().workArea }));
  await overlay.screenshot({ path: path.join(OUT, '01-toy.png'), clip: { x: Math.max(0, tb.x - tb.a.x - 160), y: Math.max(0, tb.y - tb.a.y - 160), width: 320, height: 200 } }).catch(() => {});
  await setting(app, 'toy', false);
  check(!(await main(app, () => global.__theo.toy.enabled)) && (await main(app, () => global.__theo.cat.renderState().toy)) === null && (await main(app, () => global.__theo.settings().toy)) === false, 'Toy off: it disappears (and that is remembered)');
  await setting(app, 'toy', true);
  check(await main(app, () => global.__theo.toy.enabled && !!global.__theo.cat.renderState().toy), 'Toy on: it comes back');

  // resting spot: when he isn't being used he goes to one side and rests there
  check((await main(app, () => global.__theo.settings().restSide)) === 'right', 'he rests on the right side by default');
  await setting(app, 'restSide', 'left');
  check((await main(app, () => global.__theo.cat.restSide)) === 'left' && (await main(app, () => global.__theo.settings().restSide)) === 'left', 'Resting spot → Left side');
  // (toy put away here: bringing it along to his spot is checked in the unit tests)
  await main(app, () => global.__theo.applySetting('toy', false));
  await main(app, () => { const c = global.__theo.cat; c.restAfter = 0.5; c.lastUse = -1e6; c.goTo('Idle', 0); });
  await checkWait(async () => {
    const r = await main(app, () => { const c = global.__theo.cat; return { x: c.x, rx: c.restX(), s: c.state }; });
    return Math.abs(r.x - r.rx) < 30 && ['LieDown', 'Sleeping', 'SitDown', 'Sitting', 'Stretch'].includes(r.s);
  }, 'when not in use, he goes to the left side and rests there', 40000);
  await menu(app, ['Call Theo here']);
  check(!(await main(app, () => global.__theo.cat.isResting())), 'using him again (here: Call Theo here) ends the resting');
  await main(app, () => global.__theo.applySetting('toy', true));
  await main(app, () => { global.__theo.cat.restAfter = 120; });
  await setting(app, 'restSide', 'right');

  const settingsNow = JSON.parse(fs.readFileSync(path.join(DATA, 'settings.json'), 'utf8'));
  check(settingsNow.spotifyClientId === 'keep-me' && settingsNow.noteHotkey === 'CommandOrControl+Alt+N', 'settings from the older version are kept');
  check(JSON.parse(fs.readFileSync(path.join(DATA, 'data.json'), 'utf8')).reminders[0].title === 'old reminder', 'older saved data (data.json) is left untouched');
  await app.close();
}

async function musicFlow() {
  console.log('\n2. Music card (Spotify app, no login)');
  const app = await launch();
  await sleep(500);
  check(!(await main(app, () => !!global.__theo.helpWin())), 'later starts: “How to use Theo” doesn’t open again by itself');
  await menu(app, ['Music']);
  const mp = await win(app, 'music.html', '[data-t=track]');
  await checkWait(async () => (await mp.textContent('[data-t=track]')) === 'La Bachata', 'shows the current song');
  check((await mp.textContent('[data-t=artist]')).startsWith('Manuel Turizo'), 'shows the artist');
  await mp.click('[data-t=playpause]');
  await checkWait(async () => (await mp.textContent('#sub')).includes('Playing'), 'Play/Pause changes the playback state');
  await mp.click('[data-t=next]');
  await checkWait(async () => (await mp.textContent('[data-t=track]')) === 'Next Song', 'Next skips to the next song');
  await mp.click('[data-t=prev]');
  await sleep(300);
  check((await main(app, () => global.__theo.media.calls.slice())).join(',') === 'toggle,next,previous', 'Previous/Play-Pause/Next reach the Spotify app');
  await mp.click('[data-t=open-spotify]');
  await sleep(200);
  check((await main(app, () => global.__theo.opened.slice())).includes('spotify:'), 'Open Spotify launches the Spotify app');
  await checkWait(async () => /Playing in the Spotify app/.test(await mp.textContent('[data-t=from]')), 'the card says it’s playing in the Spotify app');
  // the Spotify website, playing in a browser
  await mp.click('[data-t=open-spotify-web]');
  await checkWait(async () => (await main(app, () => global.__theo.opened.slice())).includes('https://open.spotify.com/'), '“Web” opens open.spotify.com in the browser');
  await mp.click('[data-t=open-youtube]');
  await checkWait(async () => (await main(app, () => global.__theo.opened.slice())).includes('https://www.youtube.com/'), '“YouTube” opens YouTube in the browser');
  await main(app, () => { Object.assign(global.__theo.media.fake, { source: 'browser', browser: 'Chrome', title: 'Website Song', artist: 'Web Artist', playing: true }); });
  await checkWait(async () => (await mp.textContent('[data-t=track]')) === 'Website Song' && /Playing in Chrome/.test(await mp.textContent('[data-t=from]')), 'Spotify on the website (in Chrome) shows on the card too');
  await main(app, () => { Object.assign(global.__theo.media.fake, { site: 'YouTube', title: 'A Music Video', artist: 'Some Channel' }); });
  await checkWait(async () => /On YouTube in Chrome/.test(await mp.textContent('[data-t=from]')) && (await mp.textContent('[data-t=track]')) === 'A Music Video',
    'a browser playing YouTube: the card says so (“On YouTube in Chrome”)');
  await main(app, () => { Object.assign(global.__theo.media.fake, { site: '', title: 'Website Song', artist: 'Web Artist' }); });
  const nCalls = await main(app, () => global.__theo.media.calls.length);
  await mp.click('[data-t=next]');
  await checkWait(async () => (await main(app, () => global.__theo.media.calls.length)) === nCalls + 1, '…and the buttons control it');
  await main(app, () => { Object.assign(global.__theo.media.fake, { source: 'app', browser: '', playing: false }); });
  await shot(mp, '02-music');
  await main(app, () => { global.__theo.media.fake.running = false; });
  await checkWait(async () => (await mp.textContent('[data-t=track]')) === 'Spotify isn’t open', 'Spotify closed: explained, the card keeps working');
  await app.close();
}

async function extrasFlow() {
  console.log('\n4. Focus timer, music, settings and the app icon');
  const sPrev = JSON.parse(fs.readFileSync(path.join(DATA, 'settings.json'), 'utf8'));
  fs.writeFileSync(path.join(DATA, 'settings.json'), JSON.stringify(Object.assign(sPrev, { welcomeShown: '2.5.0' })));
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  check(fs.existsSync(path.join(ROOT, 'build', 'icon.png')) && pkg.build.files.includes('build/icon.png') && pkg.build.win.icon === 'build/icon.png',
    'Theo’s face is the app icon (installer, app and every window)');
  const app = await launch();
  const hpU = await win(app, 'welcome.html', '[data-t=help]');
  check(await hpU.isVisible('[data-t=help]'), 'after an update, How to use Theo opens once to show what’s new');
  await hpU.click('[data-t=done]').catch(() => {});
  await checkWait(async () => (await main(app, ({ app: a }) => global.__theo.settings().welcomeShown === a.getVersion())), '…and not again for this version');
  check(!/Open coats folder/.test(JSON.stringify(await main(app, () => global.__theo.handlers['settings:get']()))), 'no coats folder any more');
  const labels = await main(app, () => global.__theo.menuLabels());
  check(labels.includes('⏱ Focus timer…') && labels.includes('⚙ Settings…'), 'the menu has Focus timer and Settings');

  // ---- focus timer
  await main(app, () => global.__theo.applySetting('restSide', 'off'));   // nap right where he is (quicker to check)
  await menu(app, ['Focus timer']);
  const fp = await win(app, 'focus.html', '[data-t=clock]');
  check((await fp.textContent('[data-t=clock]')) === '25:00' && /25 min focus · 5 min break/.test(await fp.textContent('[data-t=lengths]')), 'the focus card shows 25 minutes of focus, then a 5-minute break');
  await fp.click('[data-t=start]');
  await checkWait(async () => (await main(app, () => global.__theo.focus.phase)) === 'focus' && /24:5\d|25:00/.test(await fp.textContent('[data-t=clock]')), 'Start focus: the clock counts down');
  check(await main(app, () => global.__theo.cat.focusing), 'Theo settles down while you focus');
  check(/^⏱ 2[45]:\d\d$/.test(await main(app, () => global.__theo.cat.renderState().label)), 'a small clock shows the time left above Theo');
  await sleep(300);
  await catShot(app, '07a-focus-clock');
  check((await main(app, () => global.__theo.menuLabels())).some(l => /Focus timer \(focusing\)/.test(l)), 'the menu shows a focus session is running');
  await checkWait(async () => ['LieDown', 'Sleeping'].includes(await main(app, () => global.__theo.cat.state)), '…and naps beside you', 20000);
  await fp.click('[data-t=pause]');
  const held = await fp.textContent('[data-t=clock]');
  await sleep(1500);
  check((await fp.textContent('[data-t=clock]')) === held && /paused/i.test(await fp.textContent('[data-t=phase]')), 'Pause holds the clock');
  await fp.click('[data-t=resume]');
  // the focus session ends (moved forward for the test): break time
  await main(app, () => { const f = global.__theo.focus; f.endsAt = Date.now() - 1; global.__theo.focusTick(); });
  check((await main(app, () => global.__theo.focus.phase)) === 'break', 'when focus time is up, the break starts by itself');
  check(/^☕ [45]:\d\d$/.test(await main(app, () => global.__theo.cat.renderState().label)), '…and the clock above him shows the break');
  check((await main(app, () => global.__theo.notices.at(-1).title)) === 'Time for a break! 🐾', '…with a Windows notification');
  check((await main(app, () => global.__theo.chimes.at(-1))) === 'focus', '…and Theo meows');
  check(!(await main(app, () => global.__theo.cat.focusing)) && ['WakeUp', 'Stretch', 'Idle'].includes(await main(app, () => global.__theo.cat.state)), '…and Theo wakes up and stretches');
  await checkWait(async () => /Break/.test(await fp.textContent('[data-t=phase]')) && /4:5\d|5:00/.test(await fp.textContent('[data-t=clock]')), 'the card counts down the 5-minute break');
  await shot(fp, '07-focus-break');
  await main(app, () => { const f = global.__theo.focus; f.endsAt = Date.now() - 1; global.__theo.focusTick(); });
  check((await main(app, () => global.__theo.notices.at(-1).title)) === 'Break’s over', 'when the break ends, a notification asks about another round');
  await checkWait(async () => /Start another round/.test(await fp.textContent('[data-t=start]')) && /1 focus session done today/.test(await fp.textContent('[data-t=note]')), '…the card offers another round and counts today’s sessions');
  await fp.click('[data-t=start]');
  await fp.click('[data-t=stop]');
  await checkWait(async () => (await main(app, () => global.__theo.focus.phase)) === 'idle' && !(await main(app, () => global.__theo.cat.focusing)), 'Stop ends the session and Theo is free again');
  check((await main(app, () => global.__theo.cat.renderState().label)) === '', '…and the clock above him goes away');
  await main(app, () => global.__theo.applySetting('restSide', 'right'));

  // ---- his new drawings: playing with the yarn, and dancing
  for (const coat of ['Theo-Clear.json', 'Classic-Theo.json']) {
    await main(app, (_e, c) => global.__theo.applySetting('coat', c), coat);
    check(await main(app, () => ['toyA', 'toyB', 'danceA', 'danceB'].every(n => global.__theo.cat.sheet.anims[n] && global.__theo.cat.sheet.anims[n].name === n) && global.__theo.cat.sheet.toyBall.toyA.every(Boolean)),
      `${coat.replace('.json', '').replace('-', ' ')} has the new toy and dance animations`);
  }
  await main(app, () => { const c = global.__theo.cat, t = global.__theo.toy; c.lastUse = 1e12; c.energy = 95; t.place(c.x + 220 * c.scale); c.toyBats = 1; c.goTo('ToyChase'); });
  await checkWait(async () => main(app, () => global.__theo.cat.state === 'ToyPlay' && global.__theo.toy.hidden && global.__theo.cat.renderState().toy === null),
    'reaching his toy, he plays with it in his own drawings (the real ball steps aside)', 8000);
  await catShot(app, '01b-toy-play-drawn');
  await checkWait(async () => main(app, () => global.__theo.cat.state !== 'ToyPlay' && !global.__theo.toy.hidden && !!global.__theo.cat.renderState().toy),
    '…and afterwards the real ball is back', 8000);
  await sleep(1200);
  await catShot(app, '01c-toy-real-ball');
  await main(app, () => { const c = global.__theo.cat; c.lastUse = -1e6; c.restAfter = 120; c.lastUse = global.__theo.cat.now; c.goTo('Sitting', 30);
    // the ball from the toy test may still be rolling: a rolling ball can (rightly) pull him out of a dance
    const t = global.__theo.toy; t.vx = t.vy = 0; c.toyCooldown = c.now + 10; });

  // ---- Theo reacts to music
  await main(app, () => { const f = global.__theo.media.fake; f.running = true; f.active = true; f.playing = true; f.title = 'La Bachata'; f.artist = 'Manuel Turizo'; });
  await checkWait(async () => main(app, () => global.__theo.cat.music), 'while Spotify plays, Theo notices the music');
  const startState = await main(app, () => global.__theo.cat.state);
  check(startState === 'Dance', `when the music starts, he dances${startState === 'Dance' ? '' : ` (he was “${startState}”)`}`);
  await checkWait(async () => (await main(app, () => global.__theo.cat.player.anim.name)) === 'danceB' || (await main(app, () => global.__theo.cat.state)) !== 'Dance', '…through his dance moves', 6000);
  await checkWait(async () => (await main(app, () => global.__theo.cat.particles.map(p => p.text))).some(t => t === '♪' || t === '♫'), '…music notes float up', 8000);
  check((await main(app, () => global.__theo.cat.particles.map(p => p.text))).includes('🎵 La Bachata — Manuel Turizo')
    || (await main(app, () => global.__theo.musicSongShown())) === 'La Bachata — Manuel Turizo', '…and a “now playing” bubble shows the song');
  await main(app, () => { const f = global.__theo.media.fake; f.title = 'Next Song'; f.artist = 'Someone'; });
  await checkWait(async () => (await main(app, () => global.__theo.musicSongShown())) === 'Next Song — Someone', 'a new song gets its own bubble');
  await main(app, () => { global.__theo.media.fake.playing = false; });
  await checkWait(async () => !(await main(app, () => global.__theo.cat.music)), 'when the music stops, so do the notes');

  // ---- settings, all in one place
  await menu(app, ['Settings']);
  const sp = await win(app, 'settings.html', '[data-t=size]');
  check(await sp.isVisible('[data-t=size]'), 'the Settings window opens');
  const sText = await sp.textContent('[data-t=settings]');
  check(['Size', 'Coat', 'Chase my cursor', 'toy', 'Resting spot', 'Start with Windows', 'Focus for', 'React to music', 'song name', 'Gemini API key', 'Recent questions', 'How to use Theo'].every(t => sText.includes(t)),
    'Settings has everything in one place: Theo, focus timer, music, Ask Theo, help');
  await sp.selectOption('[data-t=size]', 'Large');
  await checkWait(async () => (await main(app, () => global.__theo.settings().size)) === 'Large' && (await main(app, () => global.__theo.cat.scale)) === 0.8, 'changing Size takes effect straight away');
  await sp.selectOption('[data-t=size]', 'Medium');
  await sp.fill('[data-t=focusMinutes]', '45'); await sp.press('[data-t=focusMinutes]', 'Enter');
  await sp.fill('[data-t=breakMinutes]', '10'); await sp.press('[data-t=breakMinutes]', 'Enter');
  await checkWait(async () => /45 min focus · 10 min break/.test(await fp.textContent('[data-t=lengths]')), 'focus and break lengths change (and the focus card follows)');
  await sp.fill('[data-t=focusMinutes]', '37'); await sp.press('[data-t=focusMinutes]', 'Enter');
  await checkWait(async () => (await main(app, () => global.__theo.settings().focusMinutes)) === 37, 'any number of minutes can be typed (37)');
  await sp.fill('[data-t=focusMinutes]', '0'); await sp.press('[data-t=focusMinutes]', 'Enter');
  await checkWait(async () => /from 1 to 240/.test(await sp.textContent('#msg')) && (await main(app, () => global.__theo.settings().focusMinutes)) === 37 && (await sp.inputValue('[data-t=focusMinutes]')) === '37',
    'a number out of range is refused, with a clear message, and the box goes back');
  await sp.uncheck('[data-t=toy]');
  await checkWait(async () => !(await main(app, () => global.__theo.toy.enabled)) && (await main(app, () => global.__theo.settings().toy)) === false, 'the toy can be switched off here');
  await sp.check('[data-t=toy]');
  await sp.selectOption('[data-t=restSide]', 'left');
  await checkWait(async () => (await main(app, () => global.__theo.cat.restSide)) === 'left', 'Resting spot changes here');
  await sp.check('[data-t=startWithWindows]');
  await checkWait(async () => (await main(app, () => global.__theo.handlers['settings:get']().values.startWithWindows)) === true, 'Start with Windows can be switched on here');
  await sp.uncheck('[data-t=startWithWindows]');
  await sp.uncheck('[data-t=musicReacts]');
  await checkWait(async () => (await main(app, () => global.__theo.settings().musicReacts)) === false && await sp.isDisabled('[data-t=nowPlaying]'), '“React to music” can be switched off (and the song option with it)');
  await main(app, () => { global.__theo.media.fake.playing = true; });
  await sleep(1200);
  check(!(await main(app, () => global.__theo.cat.music)), '…then Theo ignores the music');
  await sp.check('[data-t=musicReacts]');
  const menuNow = await main(app, () => global.__theo.menuLabels());
  check(menuNow.includes('⚙ Settings…') && (await main(app, () => global.__theo.settings().restSide)) === 'left', 'Settings changes are saved straight away');
  check(/Not added yet/.test(await sp.textContent('[data-t=key-state]')), 'Settings shows whether your Gemini key is added');
  await sp.click('[data-t=open-ask]');
  await checkWait(async () => main(app, () => !!global.__theo.chatWin()), '“Open Ask Theo” opens the chat');
  await shot(sp, '08-settings');
  await main(app, () => global.__theo.applySetting('restSide', 'right'));
  await main(app, () => { global.__theo.applySetting('focusMinutes', 25); global.__theo.applySetting('breakMinutes', 5); });

  // ---- reminders
  check((await main(app, () => global.__theo.menuLabels())).includes('⏰ Reminders…'), 'the menu has Reminders');
  await menu(app, ['Reminders']);
  const rp = await win(app, 'reminders.html', '[data-t=remind-input]');
  check(await rp.isVisible('[data-t=remind-none]'), 'no reminders to start with');
  await rp.fill('[data-t=remind-input]', 'in 10 minutes take the washing out');
  await rp.press('[data-t=remind-input]', 'Enter');
  await checkWait(async () => (await rp.locator('[data-t=remind-item]').count()) === 1 && /Got it/.test(await rp.textContent('[data-t=remind-msg]')), '“in 10 minutes take the washing out” is added');
  check(/today|tomorrow/.test(await rp.textContent('[data-t=remind-item]')) && /Take the washing out/.test(await rp.textContent('[data-t=remind-item]')), '…showing when and what');
  check((await main(app, () => global.__theo.menuLabels())).includes('⏰ Reminders (1)…'), '…and the menu shows how many are coming up');
  await rp.fill('[data-t=remind-input]', 'take a break whenever');
  await rp.press('[data-t=remind-input]', 'Enter');
  await checkWait(async () => /When should I remind you/.test(await rp.textContent('[data-t=remind-msg]')), 'without a time, Theo asks when (instead of guessing)');
  await shot(rp, '09-reminders');
  await checkWait(async () => /--reminder-wake[\s\S]*Register-ScheduledTask/.test(await main(app, () => global.__theo.wakeLog.at(-1) || '')),
    'a reminder coming up: Task Scheduler is set to open Theo then, in case he is closed');
  await rp.click('[data-t=remind-calendar]');
  await checkWait(async () => /^https:\/\/calendar\.google\.com\/calendar\/render\?action=TEMPLATE&text=Take\+the\+washing\+out&dates=\d{8}T\d{6}Z/.test(await main(app, () => global.__theo.opened.at(-1) || '')),
    '📅 opens Google Calendar with the reminder filled in');
  await rp.click('[data-t=remind-remove]');
  await checkWait(async () => (await rp.locator('[data-t=remind-item]').count()) === 0, 'a reminder can be removed');
  await checkWait(async () => /^Unregister-ScheduledTask/.test(await main(app, () => global.__theo.wakeLog.at(-1) || '')),
    '…and with none left, the Task Scheduler task is removed');
  await main(app, () => { const c = global.__theo.cat; c.goTo('Sleeping', 999); global.__theo.reminders().add(Date.now() + 200, 'Submit the form'); });
  await checkWait(async () => (await main(app, () => (global.__theo.notices.at(-1) || {}).body)) === 'Submit the form', 'when it’s time, a Windows notification shows the reminder', 5000);
  check((await main(app, () => global.__theo.chimes.at(-1))) === 'reminder', '…and Theo meows');
  check((await main(app, () => global.__theo.cat.renderState().notice)) === '⏰ Submit the form' && !['Sleeping', 'LieDown'].includes(await main(app, () => global.__theo.cat.state)),
    '…and Theo wakes up and shows it above his head');
  await sleep(12000);
  check((await main(app, () => global.__theo.cat.renderState().notice)) === '⏰ Submit the form', 'the reminder stays shown until you click Theo');
  await catShot(app, '09b-reminder-tag');
  await main(app, () => { const c = global.__theo.cat; c.goTo('Idle', 5); c.onClicked(); });
  check((await main(app, () => global.__theo.cat.renderState().notice)) === '', 'clicking Theo dismisses it');
  await main(app, () => global.__theo.reminders().add(Date.now() - 30 * 60000, 'Call Mum'));
  await checkWait(async () => /Call Mum \(missed: it was due/.test(await main(app, () => (global.__theo.notices.at(-1) || {}).body)), 'a reminder missed while Theo wasn’t running still comes, marked as missed', 5000);
  await main(app, () => { global.__theo.cat.notices = []; });

  // ---- quiet mode
  check((await main(app, () => global.__theo.menuLabels())).includes('🤫 Quiet mode'), 'the menu has Quiet mode');
  await menu(app, ['Quiet mode']);
  check(await main(app, () => global.__theo.settings().quiet && global.__theo.cat.quiet), 'Quiet mode switches on from the menu (and is remembered)');
  await main(app, () => { const c = global.__theo.cat; c.setMusic(false); c.goTo('Sitting', 30); c.particles = []; global.__theo.media.fake.playing = true; });
  await sleep(2500);
  check(await main(app, () => global.__theo.cat.music && global.__theo.cat.state !== 'Dance' && !global.__theo.cat.particles.some(p => /[♪♫🎵]/.test(p.text))),
    '…music plays but Theo stays calm: no dancing, notes or song names');
  check(await main(app, () => { const c = global.__theo.cat; c.chaseEnabled = true; c.cursorSpeed = 5000; return !c.isBusy() || c.state !== 'Chase'; }), '…and he doesn’t chase the cursor');
  await menu(app, ['Quiet mode']);
  check(!(await main(app, () => global.__theo.settings().quiet || global.__theo.cat.quiet)), 'Quiet mode switches off again');
  await main(app, () => { global.__theo.media.fake.playing = false; });

  // ---- gentle break nudges
  check((await main(app, () => global.__theo.settings().breakNudge)) === 0, 'break nudges are off unless you choose them');
  check(await setting(app, 'breakNudge', 20), 'Settings: nudge every 20 minutes');
  await main(app, () => { global.__theo.setTestIdle(0); const c = global.__theo.cat; c.goTo('Sitting', 30); c.particles = []; global.__theo.nudgeTick(19 * 60); });
  check(!(await main(app, () => global.__theo.cat.particles.some(p => /Look away/.test(p.text)))), 'no nudge before 20 minutes of use');
  await main(app, () => global.__theo.nudgeTick(60));
  check(await main(app, () => global.__theo.cat.particles.some(p => p.text === '👀 Look away for 20 seconds') && ['Stretch', 'WakeUp'].includes(global.__theo.cat.state)),
    'after 20 minutes of use, Theo stretches and suggests looking away');
  await main(app, () => { global.__theo.nudgeTick(15 * 60); global.__theo.setTestIdle(400); global.__theo.nudgeTick(15); });
  check((await main(app, () => global.__theo.nudgeUsed())) === 0, 'time away from the computer counts as a break');
  await main(app, () => global.__theo.setTestIdle(0));
  await setting(app, 'breakNudge', 0);

  // ---- shortcuts
  check(await main(app, () => global.__theo.settings().shortcuts !== false), 'keyboard shortcuts are on by default');
  check(await setting(app, 'shortcuts', false) && !(await main(app, () => global.__theo.settings().shortcuts)), 'they can be switched off in Settings');
  await setting(app, 'shortcuts', true);
  await app.close();
}

async function chatFlow() {
  console.log('\n3. Ask Theo: Theo’s own chat, answered by Gemini with your free key (stand-in API)');
  // left over from older versions: removed on start
  fs.writeFileSync(path.join(DATA, 'ai-key.bin'), 'old-encrypted-key');
  for (const p of ['chatgpt', 'claude', 'gemini']) {
    fs.mkdirSync(path.join(DATA, 'Partitions', p), { recursive: true });
    fs.writeFileSync(path.join(DATA, 'Partitions', p, 'Cookies'), 'old');
  }
  const s0 = JSON.parse(fs.readFileSync(path.join(DATA, 'settings.json'), 'utf8'));
  fs.writeFileSync(path.join(DATA, 'settings.json'), JSON.stringify(Object.assign(s0, { assistant: 'claude', askIn: 'browser', assistantChosen: true })));
  const mock = await startMockGemini();
  let app = await launch({ THEO_GEMINI_API: mock.base, THEO_WEATHER_API: mock.base });
  check(!fs.existsSync(path.join(DATA, 'ai-key.bin')) && !['chatgpt', 'claude', 'gemini'].some(p => fs.existsSync(path.join(DATA, 'Partitions', p))),
    'old keys and website sign-ins from earlier versions are deleted');
  const sNow = await main(app, () => global.__theo.settings());
  check(!['assistant', 'askIn', 'assistantChosen'].some(k => k in sNow), '…and their old settings too');

  await menu(app, ['Ask Theo']);
  let cp = await win(app, 'chat.html', '[data-t=setup]');
  const size = await main(app, ({ screen }) => {
    const w = global.__theo.chatWin(), b = w.getBounds(), a = screen.getDisplayMatching(b).workArea;
    return { b, a };
  });
  check(Math.abs(size.b.width - Math.round(size.a.width / 2)) <= 6 && Math.abs(size.b.height - Math.round(size.a.height / 2)) <= 6,
    `the chat starts at a quarter of the screen (${size.b.width}×${size.b.height} of ${size.a.width}×${size.a.height})`);

  // no key yet: the setup screen comes first, and there's nothing to type a question into
  check(await cp.isVisible('[data-t=setup]') && !(await cp.isVisible('[data-t=input]')), 'no key yet: the setup screen shows first (asking needs a key)');
  const setupText = await cp.textContent('[data-t=setup]');
  check(/free API key/.test(setupText) && /no card or payment/.test(setupText), 'it explains the key is free, no card needed');
  check(/Google may use them to improve its products/.test(setupText) && /18 or over/.test(setupText) && /encrypted on this computer/.test(setupText) && /don’t share yours/.test(setupText),
    'privacy: free-tier data use, 18+, stored encrypted, don’t share your key');
  await cp.click('[data-t=open-studio]');
  await checkWait(async () => (await main(app, () => global.__theo.opened.slice())).includes('https://aistudio.google.com/apikey'), '“Google AI Studio” opens the page to create a key');
  await shot(cp, '03-ask-setup');
  await cp.fill('[data-t=api-key]', 'AIza-wrong');
  await cp.click('[data-t=save-key]');
  await checkWait(async () => /didn’t accept that key/.test(await cp.textContent('[data-t=setup-msg]')), 'a wrong key is rejected with a clear message');
  check(!(await cp.isVisible('[data-t=input]')), '…and you still can’t ask');
  await cp.fill('[data-t=api-key]', VALID_GEMINI_KEY);
  await cp.press('[data-t=api-key]', 'Enter');
  await checkWait(async () => cp.isVisible('[data-t=input]'), 'a valid key is checked, saved, and the chat opens');
  const keyFile = path.join(DATA, 'gemini-key.bin');
  check(fs.existsSync(keyFile) && !fs.readFileSync(keyFile, 'latin1').includes('AIza'), 'the key is stored encrypted, not in plain text');
  check(await cp.isVisible('[data-t=empty]'), 'an empty chat invites the first question');

  // a question: the answer streams into Theo's own chat
  mock.state.reply = 'Imagine your toy is in a locker. A **pointer** is a note with the locker number.\n\n```cpp\nint toy = 7;\nint* note = &toy;\n```';
  mock.state.mode = 'slow';
  const nWindows = await main(app, ({ BrowserWindow }) => BrowserWindow.getAllWindows().length);
  const fit = await main(app, ({ screen }) => { const b = global.__theo.chatWin().getBounds(), c = global.__theo.cat, a = screen.getDisplayNearestPoint({ x: b.x, y: b.y }).workArea;
    return { bottom: b.y + b.height, catTop: a.y + a.height - c.standHeight() }; });
  check(fit.bottom <= fit.catTop, `Ask Theo opens above Theo's head, so he never covers the typing box (${fit.bottom} ≤ ${Math.round(fit.catTop)})`);
  await cp.fill('[data-t=input]', 'Explain C++ pointers as if I’m ten.');
  await cp.press('[data-t=input]', 'Enter');
  await checkWait(async () => (await cp.locator('[data-t=msg-user]').count()) === 1, 'your question appears in the chat');
  await checkWait(async () => cp.isVisible('[data-t=stop]'), 'while Theo answers, Stop is shown');
  check(await main(app, () => global.__theo.cat.thinking), 'Theo shows his thinking dots on the desktop while answering');
  await checkWait(async () => !(await cp.isVisible('[data-t=stop]')), 'the answer finishes', 15000);
  const ans = cp.locator('[data-t=msg-assistant]').last();
  check((await ans.locator('strong').first().textContent()) === 'pointer' && (await ans.locator('[data-t=codeblock] pre').textContent()).includes('int* note = &toy;'),
    'the answer appears in Theo’s own chat, nicely formatted (bold, code block)');
  check((await main(app, ({ BrowserWindow }) => BrowserWindow.getAllWindows().length)) === nWindows && (await main(app, () => global.__theo.opened.length)) === 1,
    '…no new window opens, nothing opens in the browser');
  check(!(await main(app, () => global.__theo.cat.thinking)), 'Theo stops thinking when the answer is done');
  await checkWait(async () => /1 question today · free limit resets at/.test(await cp.textContent('[data-t=usage]')), 'a gentle note shows today’s questions and when the free limit resets');
  await cp.click('[data-t=see-limits]');
  await checkWait(async () => (await main(app, () => global.__theo.opened.at(-1))) === 'https://aistudio.google.com/rate-limit?timeRange=last-28-days', '“See my limits” opens your exact limits in Google AI Studio');
  await main(app, () => { global.__theo.opened.length = 1; });
  const req1 = mock.state.requests.at(-1).body;
  check(req1.model === 'gemini-4-hydrogen' && req1.stream === true && req1.input === 'Explain C++ pointers as if I’m ten.' && !req1.previous_interaction_id,
    'sent to Gemini 4 Hydrogen (free tier), streamed');
  mock.state.mode = 'ok';
  await shot(cp, '04-ask-answer');

  // follow-up, copy, links, HTML
  mock.state.reply = 'Here you go:\n\n```text\nDear Hiring Team,\nI love building things.\n```\n\nMore at [the docs](https://example.com/docs). <img src=x onerror="alert(1)">';
  await cp.fill('[data-t=input]', 'Now write me a short cover letter opening.');
  await cp.press('[data-t=input]', 'Enter');
  await checkWait(async () => (await cp.locator('[data-t=msg-assistant]').count()) === 2 && !(await cp.isVisible('[data-t=stop]')), 'a follow-up gets its own answer');
  check(mock.state.requests.at(-1).body.previous_interaction_id === 'v1_test_1', '…and continues the same conversation');
  await cp.locator('[data-t=msg-assistant]').last().locator('[data-t=copy-code]').click();
  await checkWait(async () => (await main(app, ({ clipboard }) => clipboard.readText())) === 'Dear Hiring Team,\nI love building things.', 'Copy on a code block copies exactly that text', 3000);
  await cp.locator('[data-t=msg-assistant]').last().locator('.tools [data-t=copy]').click();
  await checkWait(async () => (await main(app, ({ clipboard }) => clipboard.readText())).startsWith('Here you go:'), 'Copy under an answer copies the whole answer', 3000);
  await cp.locator('[data-t=msg-assistant]').last().locator('a').click();
  await checkWait(async () => (await main(app, () => global.__theo.opened.slice())).includes('https://example.com/docs'), 'links in answers open in your browser');
  check((await cp.locator('[data-t=msg-assistant]').last().locator('img').count()) === 0, 'HTML in an answer is shown as text, never run');

  // weather: Theo fetches the forecast (from a stand-in for Open-Meteo) and Gemini answers from it
  mock.state.reply = 'Tomorrow in Nottingham: light rain, 2 to 9°C. Take an umbrella!';
  await cp.fill('[data-t=input]', 'whats the weather tomorrow in nottingham?');
  await cp.press('[data-t=input]', 'Enter');
  await checkWait(async () => !(await cp.isVisible('[data-t=stop]')) && /umbrella/.test(await cp.locator('[data-t=msg-assistant]').last().textContent()), 'a weather question gets an answer');
  const wIn = mock.state.requests.at(-1).body.input;
  check(/^\[Weather check\]\nWeather for Nottingham, England, United Kingdom/.test(wIn) && /\(tomorrow\): Light rain/.test(wIn),
    '…from the forecast Theo fetched himself (Open-Meteo), sent along with the question');
  check(/Weather data by Open-Meteo\.com/.test(await cp.locator('[data-t=msg-assistant]').last().textContent()), '…and Open-Meteo is credited under the answer');
  check((await main(app, () => global.__theo.settings())).weatherPlace === 'Nottingham', '…and the place is remembered for next time');
  await shot(cp, '04b-ask-weather');
  await menu(app, ['Settings']);
  const wsp = await win(app, 'settings.html', '[data-t=weather-place]');
  await checkWait(async () => /Nottingham/.test(await wsp.textContent('[data-t=weather-place]')), 'Settings shows the remembered weather place');
  await wsp.click('[data-t=forget-place]');
  await checkWait(async () => !('weatherPlace' in (await main(app, () => global.__theo.settings()))) && /none/.test(await wsp.textContent('[data-t=weather-place]')), '…and Forget forgets it');
  await wsp.close();

  // Shift+Enter
  const nReq = mock.state.requests.length;
  await cp.fill('[data-t=input]', 'line one');
  await cp.press('[data-t=input]', 'Shift+Enter');
  await cp.type('[data-t=input]', 'line two');
  check((await cp.inputValue('[data-t=input]')) === 'line one\nline two' && mock.state.requests.length === nReq, 'Shift+Enter adds a new line without sending');
  await cp.fill('[data-t=input]', '');

  // Stop
  mock.state.mode = 'slow';
  mock.state.reply = Array.from({ length: 60 }, (_, i) => 'word' + i).join(' ');
  await cp.fill('[data-t=input]', 'Count slowly');
  await cp.press('[data-t=input]', 'Enter');
  await waitFor(async () => (await cp.locator('[data-t=msg-assistant]').last().textContent()).includes('word2'), 8000, 'answer started');
  await cp.click('[data-t=stop]');
  await checkWait(async () => (await cp.locator('[data-t=stopped]').count()) === 1 && !(await cp.isVisible('[data-t=stop]')), 'Stop ends the answer and keeps what arrived');
  check(!(await main(app, () => global.__theo.cat.thinking)), '…and Theo stops thinking');
  mock.state.mode = 'ok';

  // problems are explained, and your question is put back
  for (const [mode, re, label] of [['rate', /free limit for today is used up/, 'the free limit'], ['down', /busy or having trouble/, 'Gemini being down']]) {
    mock.state.mode = mode;
    await cp.fill('[data-t=input]', 'Which deadline is first?');
    await cp.press('[data-t=input]', 'Enter');
    await checkWait(async () => re.test(await cp.textContent('[data-t=banner]')) && await cp.isVisible('[data-t=banner]'), `${label}: explained clearly`);
    check((await cp.inputValue('[data-t=input]')) === 'Which deadline is first?', '…and your question is put back in the box');
    if (mode === 'rate') await checkWait(async () => /Today’s free limit is used up/.test(await cp.textContent('[data-t=usage]')), '…and the note says today’s free limit is used up');
  }
  mock.state.mode = 'ok';
  mock.state.reply = 'The Arm one, on 5 December.';
  await cp.press('[data-t=input]', 'Enter');
  await checkWait(async () => (await cp.locator('[data-t=msg-assistant]').last().textContent()).includes('5 December') && !(await cp.isVisible('[data-t=banner]')), 'once it works again, the same question sends fine');

  // a reminder typed in the chat: Theo sets it himself, nothing goes to Google
  const nBefore = mock.state.requests.length;
  await cp.fill('[data-t=input]', 'remind me in 30 minutes to stretch my legs');
  await cp.press('[data-t=input]', 'Enter');
  await checkWait(async () => /I’ll remind you/.test(await cp.locator('[data-t=msg-assistant]').last().textContent()), '“remind me in 30 minutes …” in the chat sets a reminder');
  check(mock.state.requests.length === nBefore && (await main(app, () => global.__theo.reminders().upcoming().map(r => r.text))).includes('Stretch my legs'), '…without sending anything to Google');
  await main(app, () => { const r = global.__theo.reminders(); for (const x of r.upcoming()) r.remove(x.id); });

  await checkWait(async () => !(await main(app, () => global.__theo.talk.busy)), 'answers finished');

  // closing and reopening keeps the conversation and the unsent text
  const count = await cp.locator('.m').count();
  await cp.fill('[data-t=input]', 'half-typed thought');
  await sleep(500);
  await cp.press('[data-t=input]', 'Escape').catch(() => {});   // the window closes mid-keypress
  await waitFor(async () => !(await main(app, () => !!global.__theo.chatWin())), 5000, 'chat closed');
  await menu(app, ['Ask Theo']);
  cp = await win(app, 'chat.html', '[data-t=log]');
  await checkWait(async () => (await cp.locator('.m').count()) === count, 'closing and reopening keeps the conversation');
  check((await cp.inputValue('[data-t=input]')) === 'half-typed thought', '…and the unsent text');

  // New chat, recent questions
  await cp.click('[data-t=new-chat]');
  await checkWait(async () => (await cp.locator('.m').count()) === 0 && await cp.isVisible('[data-t=empty]'), 'New chat clears the conversation');
  check((await cp.locator('[data-t=recent-item]').count()) >= 4, 'the empty chat lists your recent questions');
  const wanted = await cp.locator('[data-t=recent-item]').first().getAttribute('title');
  await cp.locator('[data-t=recent-item]').first().click();
  check((await cp.inputValue('[data-t=input]')) === wanted && wanted.length > 0, 'clicking one puts it back in the box');
  await cp.press('[data-t=input]', 'Enter');
  await checkWait(async () => (await cp.locator('[data-t=msg-assistant]').count()) === 1, '…ready to ask again');
  check(!mock.state.requests.at(-1).body.previous_interaction_id, '…and a new chat starts a fresh conversation');

  // removing the key
  await cp.click('[data-t=settings]');
  check(await cp.isVisible('[data-t=remove-key]') && await cp.isVisible('[data-t=back-to-chat]'), '⚙ shows the key settings');
  await cp.click('[data-t=remove-key]');
  await checkWait(async () => !fs.existsSync(keyFile) && !(await main(app, () => global.__theo.keys.hasKey)) && !(await cp.isVisible('[data-t=input]')), 'Remove saved key deletes it, and asking needs a key again');
  await app.close();

  // after a restart: recent questions kept; no key, so setup first; Clear empties the list
  app = await launch({ THEO_GEMINI_API: mock.base });
  await menu(app, ['Ask Theo']);
  cp = await win(app, 'chat.html', '[data-t=setup]');
  check(await cp.isVisible('[data-t=setup]'), 'after a restart without a key, setup shows first');
  await cp.fill('[data-t=api-key]', VALID_GEMINI_KEY);
  await cp.click('[data-t=save-key]');
  await checkWait(async () => (await cp.locator('[data-t=recent-item]').count()) >= 4, 'recent questions are kept after a restart');
  await cp.click('[data-t=clear-recent]');
  await checkWait(async () => (await cp.locator('[data-t=recent-item]').count()) === 0, 'Clear removes the recent questions');
  check(!fs.existsSync(path.join(DATA, 'ask-recent.json')), '…from the computer too');
  check(!fs.readdirSync(DATA).some(n => /key/i.test(n) && n !== 'gemini-key.bin'), 'no other key files are stored');
  await app.close();
  await mock.close();
}

// ===================================================================================== run
(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const t0 = Date.now();
  for (const flow of [petFlow, musicFlow, extrasFlow, chatFlow]) {
    try { await flow(); }
    catch (e) {
      failed++;
      console.error(`\nERROR in ${flow.name}:`, e.stack || e);
      results.push(`ERROR ${flow.name}: ${e.message || e}`);
      if (process.env.GITHUB_ACTIONS) console.log(`::error title=E2E flow crashed::${flow.name}: ${String(e.message || e).replace(/\r?\n/g, ' ')}`);
      for (const a of [...live]) await a.close().catch(() => {});
    }
  }
  const errLog = path.join(DATA, 'error.log');
  if (fs.existsSync(errLog)) console.log('\napp error.log:\n' + fs.readFileSync(errLog, 'utf8'));
  fs.writeFileSync(path.join(OUT, 'results.txt'), results.join('\n') + '\n');
  console.log(`\n${passed} passed, ${failed} failed in ${Math.round((Date.now() - t0) / 1000)} s. Data folder: ${DATA}`);
  process.exit(failed ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
