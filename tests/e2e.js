'use strict';
// End-to-end tests: launch the real app (Electron), use the real menu actions, Music card and
// Ask Theo window (click, type, Enter), and check what happens.
//
//   npm run test:e2e            (screenshots go to tests/output/)
//
// Safety: THEO_TEST=1 with its own temporary data folder; links are recorded, not opened;
// Spotify is a pretend player (THEO_MEDIA_MOCK=1); claude.ai is a local stand-in page
// (THEO_CLAUDE_URL). No real music, browser, website or AI service is touched.

const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const { _electron: electron } = require('playwright-core');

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
  check((await main(app, () => global.__theo.settings().coat)) === 'Classic-Theo.json', 'a coat chosen in Tabby carries over to its new name (Classic Theo)');
  const labels = await main(app, () => global.__theo.menuLabels());
  check(labels.includes('\u{1F431} Switch to Theo Clear') && !labels.some(l => /tabby/i.test(l)), 'the coats are called Classic Theo and Theo Clear, no "Tabby" anywhere');

  // the right-click menu on Theo closes when you click elsewhere (his overlay takes focus only while it's open)
  const overlay = await waitFor(() => app.windows().find(w => w.url().includes('renderer')), 8000, 'overlay page');
  check(!(await main(app, () => global.__theo.overlaysFocusable())), 'Theo never takes focus normally');
  await overlay.evaluate(() => window.theoOverlay.mouse('menu'));
  await checkWait(() => main(app, () => global.__theo.catMenuOpen() && global.__theo.overlaysFocusable()), 'right-clicking Theo opens his menu, ready to close on an outside click');
  await main(app, () => global.__theo.closeCatMenu());
  await checkWait(async () => !(await main(app, () => global.__theo.catMenuOpen() || global.__theo.overlaysFocusable())), 'once the menu closes, Theo goes back to never taking focus');
  check(labels.indexOf('\u{1F4AC} Ask Theo…') === 2 && labels.indexOf('\u{1F3B5} Music…') === 3,
    'Ask Theo and Music are at the top of the right-click / tray menu');
  check(['Call Theo here', "Let's play!", 'Time for a nap', 'Chase my cursor', 'Coat', 'Size', 'Hide Theo', 'Say goodbye (quit)'].every(l => labels.includes(l)),
    'all the original pet controls are still there');

  await menu(app, ['Call Theo here']);
  check((await main(app, () => global.__theo.cat.state)) === 'Airborne', 'Call Theo here: he drops in at the cursor');
  await sleep(1500);
  // a chase ends by itself when the mouse is still (original behaviour), so read it straight after the click
  check((await main(app, () => { global.__theo.clickMenu(["Let's play!"]); return global.__theo.cat.state; })) === 'Chase', "Let's play!: he starts chasing");
  await menu(app, ['Time for a nap']);
  check((await main(app, () => global.__theo.cat.state)) === 'LieDown', 'Time for a nap: he lies down');
  await menu(app, ['Size', 'Large']);
  check((await main(app, () => global.__theo.cat.scale)) === 0.8 && (await main(app, () => global.__theo.settings().size)) === 'Large', 'Size → Large');
  await menu(app, ['Size', 'Medium']);
  await menu(app, ['Chase my cursor']);
  check((await main(app, () => global.__theo.settings().chase)) === false && !(await main(app, () => global.__theo.cat.chaseEnabled)), 'Chase my cursor can be switched off');
  await menu(app, ['Chase my cursor']);
  const coatBefore = await main(app, () => global.__theo.settings().coat);
  await menu(app, ['Switch to']);
  check((await main(app, () => global.__theo.settings().coat)) !== coatBefore, 'Switch coat changes his coat');
  await menu(app, ['Switch to']);
  await menu(app, ['Hide Theo']);
  check(!(await main(app, () => global.__theo.overlaysVisible())), 'Hide Theo hides him');
  await menu(app, ['Hide Theo']);
  await checkWait(() => main(app, () => global.__theo.overlaysVisible()), '…and shows him again');

  // the toy: a ball of yarn beside him, which can be switched off and on
  check(labels.includes('\u{1F9F6} Toy') && labels.includes('Resting spot'), 'the menu has Toy and Resting spot');
  const toyNow = await main(app, () => ({ on: global.__theo.toy.enabled, x: global.__theo.toy.x, catX: global.__theo.cat.x }));
  check(toyNow.on && Math.abs(toyNow.x - toyNow.catX) < 400, 'his toy is on the taskbar near him');
  await main(app, () => { global.__theo.toy.kick(600, -300); });
  await checkWait(async () => (await main(app, () => global.__theo.toy.speed)) === 0 &&
    (await main(app, () => global.__theo.toy.x)) !== toyNow.x, 'the toy rolls when batted and comes to rest');
  const tb = await main(app, ({ screen }) => ({ x: global.__theo.toy.x, y: global.__theo.toy.y, r: global.__theo.toy.r, a: screen.getPrimaryDisplay().workArea }));
  await overlay.screenshot({ path: path.join(OUT, '01-toy.png'), clip: { x: Math.max(0, tb.x - tb.a.x - 160), y: Math.max(0, tb.y - tb.a.y - 160), width: 320, height: 200 } }).catch(() => {});
  await menu(app, ['Toy']);
  check(!(await main(app, () => global.__theo.toy.enabled)) && (await main(app, () => global.__theo.cat.renderState().toy)) === null && (await main(app, () => global.__theo.settings().toy)) === false, 'Toy off: it disappears (and that is remembered)');
  await menu(app, ['Toy']);
  check(await main(app, () => global.__theo.toy.enabled && !!global.__theo.cat.renderState().toy), 'Toy on: it comes back');

  // resting spot: when he isn't being used he goes to one side and rests there
  check((await main(app, () => global.__theo.settings().restSide)) === 'right', 'he rests on the right side by default');
  await menu(app, ['Resting spot', 'Left side']);
  check((await main(app, () => global.__theo.cat.restSide)) === 'left' && (await main(app, () => global.__theo.settings().restSide)) === 'left', 'Resting spot → Left side');
  await main(app, () => { const c = global.__theo.cat; c.restAfter = 0.5; c.lastUse = -1e6; c.goTo('Idle', 0); });
  await checkWait(async () => {
    const r = await main(app, () => { const c = global.__theo.cat; return { x: c.x, rx: c.restX(), s: c.state }; });
    return Math.abs(r.x - r.rx) < 30 && ['LieDown', 'Sleeping', 'SitDown', 'Sitting', 'Stretch'].includes(r.s);
  }, 'when not in use, he goes to the left side and rests there', 40000);
  await menu(app, ['Call Theo here']);
  check(!(await main(app, () => global.__theo.cat.isResting())), 'using him again (here: Call Theo here) ends the resting');
  await main(app, () => { global.__theo.cat.restAfter = 120; });
  await menu(app, ['Resting spot', 'Right side']);

  const settingsNow = JSON.parse(fs.readFileSync(path.join(DATA, 'settings.json'), 'utf8'));
  check(settingsNow.spotifyClientId === 'keep-me' && settingsNow.noteHotkey === 'CommandOrControl+Alt+N', 'settings from the older version are kept');
  check(JSON.parse(fs.readFileSync(path.join(DATA, 'data.json'), 'utf8')).reminders[0].title === 'old reminder', 'older saved data (data.json) is left untouched');
  await app.close();
}

async function musicFlow() {
  console.log('\n2. Music card (Spotify app, no login)');
  const app = await launch();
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
  await shot(mp, '02-music');
  await main(app, () => { global.__theo.media.fake.running = false; });
  await checkWait(async () => (await mp.textContent('[data-t=track]')) === 'Spotify isn’t open', 'Spotify closed: explained, the card keeps working');
  await app.close();
}

// A local stand-in for claude.ai: shows the q= question, with links that lead away from Claude.
function startFakeClaude() {
  return new Promise(resolve => {
    const srv = http.createServer((req, res) => {
      const u = new URL(req.url, 'http://x');
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      const q = (u.searchParams.get('q') || '').replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
      res.end(`<!doctype html><title>Fake Claude</title><textarea id="q">${q}</textarea><p id="path">${u.pathname}</p>
        <a id="away" href="https://example.com/docs">same-tab link</a>
        <a id="popup" href="https://example.com/popup" target="_blank">new-tab link</a>
        <a id="chat" href="/chat/42">a chat</a>
        <a id="google" href="https://accounts.google.com/o/oauth2/v2/auth?client_id=test">Continue with Google</a>
        <a id="google-popup" href="https://accounts.google.com/o/oauth2/v2/auth?client_id=test" target="_blank">Google (pop-up)</a>`);
    });
    srv.listen(0, '127.0.0.1', () => resolve({ srv, base: `http://127.0.0.1:${srv.address().port}/new`, gpt: `http://127.0.0.1:${srv.address().port}/gpt/` }));
  });
}

async function chatFlow() {
  console.log('\n3. Ask Theo: hands the question to Claude (no key, no paid account)');
  // an encrypted key left by Theo 2.0 is removed on start
  fs.writeFileSync(path.join(DATA, 'ai-key.bin'), 'old-encrypted-key');
  const fake = await startFakeClaude();
  let app = await launch({ THEO_CLAUDE_URL: fake.base, THEO_CHATGPT_URL: fake.gpt });
  check(!fs.existsSync(path.join(DATA, 'ai-key.bin')), 'an API key saved by an older version is deleted');
  await menu(app, ['Ask Theo']);
  let cp = await win(app, 'chat.html', '[data-t=input]');
  check((await cp.locator('input[type=password]').count()) === 0, 'no API key setup: the question box is ready straight away');
  check(/free account works/i.test(await cp.textContent('body')), 'says a free Claude account works');
  check(/goes to Anthropic through your own account/.test(await cp.textContent('[data-t=privacy]')), 'explains where the question goes');
  check(await cp.isDisabled('[data-t=ask]'), 'Ask is disabled until something is typed');
  check(await cp.isChecked('[data-t=where-theo]'), 'opens in Theo’s own Claude window by default');
  check(!(await cp.isVisible('[data-t=recent]')), 'no recent questions yet');
  await shot(cp, '03-ask-empty');

  // Shift+Enter is a new line, not a send
  await cp.fill('[data-t=input]', 'line one');
  await cp.press('[data-t=input]', 'Shift+Enter');
  await cp.type('[data-t=input]', 'line two');
  check((await cp.inputValue('[data-t=input]')) === 'line one\nline two' && !(await main(app, () => !!global.__theo.claudeWin())), 'Shift+Enter adds a new line without asking');

  // Enter: Theo's Claude window opens with the question filled in, and it's copied
  const q = 'Explain C++ pointers as if I’m ten & show an example?\nKeep it short.';
  await cp.fill('[data-t=input]', q);
  await cp.press('[data-t=input]', 'Enter');
  const cw = await win(app, '127.0.0.1', '#q');
  check(new URL(cw.url()).searchParams.get('q') === q && (await cw.inputValue('#q')) === q, 'Theo’s Claude window opens with the question filled in, exactly as typed');
  check((await main(app, () => global.__theo.opened.length)) === 0, '…and nothing opens in the browser');
  await checkWait(async () => (await main(app, ({ clipboard }) => clipboard.readText())) === q, 'the question is also copied, to paste with Ctrl+V', 3000);
  await checkWait(async () => /Opened in Theo’s Claude window/.test(await cp.textContent('[data-t=msg]')), 'Ask Theo says where it opened and how to paste');
  check((await cp.inputValue('[data-t=input]')) === '', 'the box is cleared after asking');
  check(await main(app, () => global.__theo.cat.thinking), 'Theo shows his thinking dots as he hands it over');
  await checkWait(async () => !(await main(app, () => global.__theo.cat.thinking)), '…and goes back to normal', 6000);
  const sandboxed = await main(app, () => {
    const p = global.__theo.claudeWin().webContents.getLastWebPreferences();
    return p.sandbox === true && p.contextIsolation === true && !p.nodeIntegration && !p.preload;
  });
  check(sandboxed, 'the Claude window is sandboxed and has no access to Theo');

  // only Claude pages stay in that window; other links go to the browser
  await cw.click('#chat');
  await checkWait(async () => cw.url().includes('/chat/42'), 'Claude’s own pages open inside the window');
  await cw.evaluate(() => document.getElementById('away').click()); // Theo blocks this navigation, so don't wait for it
  await checkWait(async () => (await main(app, () => global.__theo.opened.slice())).includes('https://example.com/docs'), 'a link to another site opens in the browser');
  check(cw.url().includes('/chat/42'), '…and the Claude window stays on Claude');
  await cw.evaluate(() => document.getElementById('popup').click());
  await checkWait(async () => (await main(app, () => global.__theo.opened.slice())).includes('https://example.com/popup'), 'a new-tab link to another site opens in the browser too');
  check(app.windows().filter(w => !w.isClosed() && w.url().includes('example.com')).length === 0, '…and no stray window appears');

  // a second question reuses the same Claude window
  await cp.fill('[data-t=input]', 'What is a reference?');
  await cp.click('[data-t=ask]');
  await checkWait(async () => (await cw.inputValue('#q').catch(() => '')) === 'What is a reference?', 'the next question opens in the same Claude window');
  check(app.windows().filter(w => !w.isClosed() && w.url().includes('127.0.0.1')).length === 1, '…without opening another one');

  // ChatGPT as the other choice: same idea, its own window and its own sign-in
  check(await cp.isChecked('[data-t=use-claude]') && (await cp.textContent('[data-t=ask]')).includes('Ask in Claude'), 'Claude is the default assistant');
  await cp.check('[data-t=use-chatgpt]');
  await checkWait(async () => (await main(app, () => global.__theo.settings().assistant)) === 'chatgpt', 'choosing ChatGPT is remembered');
  check((await cp.textContent('[data-t=ask]')).includes('Ask in ChatGPT') && (await cp.textContent('[data-t=privacy]')).includes('goes to OpenAI'), '…and the window says ChatGPT / OpenAI');
  await cp.fill('[data-t=input]', 'Plan my week');
  await cp.press('[data-t=input]', 'Enter');
  const gw = await win(app, '/gpt/', '#q');
  check(new URL(gw.url()).searchParams.get('q') === 'Plan my week' && (await gw.inputValue('#q')) === 'Plan my week', 'Theo’s ChatGPT window opens with the question filled in');
  check(await main(app, () => {
    const c = global.__theo.aiWin('claude'), g = global.__theo.aiWin('chatgpt');
    const p = g.webContents.getLastWebPreferences();
    return !!c && !!g && c !== g && c.webContents.session !== g.webContents.session && p.sandbox === true && !p.preload;
  }), '…a separate, sandboxed window with its own sign-in (the Claude one stays open)');
  await checkWait(async () => /Opened in Theo’s ChatGPT window/.test(await cp.textContent('[data-t=msg]')), 'Ask Theo says it opened in ChatGPT');
  await gw.evaluate(() => document.getElementById('google').click());
  await checkWait(async () => (await main(app, () => global.__theo.googleHelpShown.length)) >= 1, 'Google sign-in in ChatGPT is explained the same way');
  await gw.evaluate(() => document.getElementById('away').click());
  await checkWait(async () => (await main(app, () => global.__theo.opened.filter(u => u === 'https://example.com/docs').length)) >= 1, 'other links from ChatGPT open in the browser');
  await cp.check('[data-t=use-claude]');
  await checkWait(async () => (await main(app, () => global.__theo.settings().assistant)) === 'claude', 'switching back to Claude');
  await main(app, () => { global.__theo.googleHelpShown.length = 0; global.__theo.opened.length = 0; });

  // recent questions
  await checkWait(async () => (await cp.locator('[data-t=recent-item]').count()) === 3, 'recent questions are listed');
  check((await cp.locator('[data-t=recent-item]').first().getAttribute('title')) === 'Plan my week', '…newest first');
  await cp.locator('[data-t=recent-item]').nth(2).click();
  check((await cp.inputValue('[data-t=input]')) === q, 'clicking a recent question puts it back in the box');
  await shot(cp, '04-ask-recent');

  // Google sign-in: explained instead of an error page; "Use email instead" keeps you here
  const openedBefore = await main(app, () => global.__theo.opened.length);
  await cw.evaluate(() => document.getElementById('google').click());
  await checkWait(async () => (await main(app, () => global.__theo.googleHelpShown.length)) >= 1, 'Continue with Google explains that Google doesn’t allow sign-in inside apps');
  check((await main(app, () => global.__theo.googleHelpShown[0])).includes('Google doesn’t allow signing in inside apps'), '…in plain words');
  check(cw.url().includes('127.0.0.1') && (await main(app, () => global.__theo.opened.length)) === openedBefore, '…“Use email instead” keeps the Claude window open, nothing else opens');
  // "Open Claude in my browser": switches to the browser and closes Theo's Claude window
  await main(app, () => { global.__theo.testAnswers.google = 1; });
  await cw.evaluate(() => document.getElementById('google-popup').click()).catch(() => {}); // the window closes
  await checkWait(async () => (await main(app, () => global.__theo.settings().askIn)) === 'browser', '“Open Claude in my browser” switches Ask Theo to the browser');
  check((await main(app, () => global.__theo.opened.at(-1))) === fake.base, '…opens Claude there');
  await checkWait(async () => !(await main(app, () => !!global.__theo.claudeWin())), '…and closes Theo’s Claude window');
  await cp.evaluate(() => dispatchEvent(new Event('focus')));
  await checkWait(async () => cp.isChecked('[data-t=where-browser]'), 'the Ask Theo window shows the new choice');
  await main(app, () => { global.__theo.testAnswers.google = 0; });

  // the browser option
  await cp.check('[data-t=where-browser]');
  await checkWait(async () => (await main(app, () => global.__theo.settings().askIn)) === 'browser', 'choosing Browser is remembered');
  const before = await main(app, () => global.__theo.opened.length);
  await cp.press('[data-t=input]', 'Enter');
  await checkWait(async () => (await main(app, () => global.__theo.opened.length)) === before + 1, 'with Browser chosen, the question opens in the browser');
  const url = new URL(await main(app, () => global.__theo.opened.at(-1)));
  check(url.searchParams.get('q') === q, '…filled in, exactly as typed');
  check(/Opened in your browser/.test(await cp.textContent('[data-t=msg]')), '…and Ask Theo says so');

  // a very long question opens an empty chat and relies on the clipboard
  const long = 'Please review this:\n' + 'int x = 0; '.repeat(800);
  await cp.fill('[data-t=input]', long);
  await cp.click('[data-t=ask]');
  await checkWait(async () => (await main(app, () => global.__theo.opened.length)) === before + 2, 'a long question still opens Claude');
  check((await main(app, () => global.__theo.opened.at(-1))) === fake.base, '…as an empty chat (too long for a link)');
  await checkWait(async () => (await main(app, ({ clipboard }) => clipboard.readText())) === long.trim(), '…with the whole question copied', 3000);
  check((await cp.textContent('[data-t=msg]')).includes('Press Ctrl+V'), '…and says to paste it');

  // signing out of Claude in Theo clears that window's sign-in
  await main(app, async ({ session }) => {
    await session.fromPartition('persist:claude').cookies.set({ url: 'https://claude.ai', name: 'sessionKey', value: 'pretend' });
    await session.fromPartition('persist:chatgpt').cookies.set({ url: 'https://chatgpt.com', name: 'session', value: 'pretend' });
  });
  await cp.click('[data-t=sign-out]');
  await checkWait(async () => (await main(app, async ({ session }) => (await session.fromPartition('persist:claude').cookies.get({})).length + (await session.fromPartition('persist:chatgpt').cookies.get({})).length)) === 0, 'Sign out clears the Claude and ChatGPT sign-ins in Theo');
  check(!(await main(app, () => !!global.__theo.aiWin('claude') || !!global.__theo.aiWin('chatgpt'))), '…and closes both windows');

  // an unsent question is kept when the window is closed and reopened
  await cp.fill('[data-t=input]', 'half-typed thought');
  await sleep(500);
  await cp.press('[data-t=input]', 'Escape').catch(() => {}); // the window closes mid-keypress
  await waitFor(async () => !(await main(app, () => !!global.__theo.chatWin())), 5000, 'chat closed');
  await menu(app, ['Ask Theo']);
  cp = await win(app, 'chat.html', '[data-t=input]');
  await checkWait(async () => (await cp.inputValue('[data-t=input]')) === 'half-typed thought', 'closing and reopening keeps the unsent question');
  await app.close();

  // recent questions and the browser choice survive a restart; Clear empties the list
  app = await launch({ THEO_CLAUDE_URL: fake.base, THEO_CHATGPT_URL: fake.gpt });
  await menu(app, ['Ask Theo']);
  cp = await win(app, 'chat.html', '[data-t=input]');
  await checkWait(async () => (await cp.locator('[data-t=recent-item]').count()) === 4, 'recent questions are kept after Theo restarts');
  check(await cp.isChecked('[data-t=where-browser]'), '…and so is the Browser choice');
  await cp.click('[data-t=clear-recent]');
  await checkWait(async () => !(await cp.isVisible('[data-t=recent]')), 'Clear removes the recent questions');
  check(!fs.existsSync(path.join(DATA, 'ask-recent.json')), '…from the computer too');
  check(!fs.readdirSync(DATA).some(n => /key/i.test(n)), 'nothing key-like is stored in the app data folder');
  await app.close();
  fake.srv.close();
}

// ===================================================================================== run
(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const t0 = Date.now();
  for (const flow of [petFlow, musicFlow, chatFlow]) {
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
