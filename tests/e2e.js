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

  // first start after installing: "How to use Theo" opens by itself
  const hp = await win(app, 'welcome.html', '[data-t=help]');
  const helpText = await hp.textContent('[data-t=help]');
  check(['My menu', 'My toy', 'My resting spot', 'Ask Theo', 'Claude', 'Gemini', 'free account', 'Music', 'Right-click me'].every(t => helpText.includes(t)),
    'first start: “How to use Theo” opens, covering the menu, toy, resting spot, Ask Theo and Music');
  await shot(hp, '00-how-to-use');
  await hp.click('[data-t=done]').catch(() => {});
  await checkWait(async () => !(await main(app, () => !!global.__theo.helpWin())) && (await main(app, () => global.__theo.settings().welcomeShown)) === true, '“Got it!” closes it and it won’t open by itself again');
  await menu(app, ['How to use Theo']);
  const hp2 = await win(app, 'welcome.html', '[data-t=help]');
  check(await hp2.isVisible('[data-t=open-ask]'), 'it can be opened again from the menu (How to use Theo…)');
  await hp2.click('[data-t=open-ask]');
  await checkWait(async () => main(app, () => !!global.__theo.chatWin()), '“Try Ask Theo” opens Ask Theo');
  await main(app, () => { global.__theo.chatWin().close(); global.__theo.helpWin() && global.__theo.helpWin().close(); });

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
  // (Theo may have wandered off during the steps above, so check the toy itself, not how far he is)
  const toyNow = await main(app, () => { const t = global.__theo.toy; return { on: t.enabled, x: t.x, onGround: Math.abs(t.y - (t.groundAt(t.x) - t.r)) < 2 }; });
  check(toyNow.on && toyNow.onGround, 'his toy sits on the taskbar');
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
      if (u.pathname.startsWith('/gemini/')) {   // the stand-in for Gemini: no ?q=, just a question box
        return res.end(`<!doctype html><title>Fake Gemini</title><div contenteditable="true" class="ql-editor" id="gem"></div>
          <a id="away" href="https://example.com/docs">same-tab link</a>
          <a id="google" href="https://accounts.google.com/ServiceLogin?continue=gemini">Sign in</a>`);
      }
      const q = (u.searchParams.get('q') || '').replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
      res.end(`<!doctype html><title>Fake Claude</title><textarea id="q">${q}</textarea><p id="path">${u.pathname}</p>
        <a id="away" href="https://example.com/docs">same-tab link</a>
        <a id="popup" href="https://example.com/popup" target="_blank">new-tab link</a>
        <a id="chat" href="/chat/42">a chat</a>
        <a id="google" href="https://accounts.google.com/o/oauth2/v2/auth?client_id=test">Continue with Google</a>
        <a id="google-popup" href="https://accounts.google.com/o/oauth2/v2/auth?client_id=test" target="_blank">Google (pop-up)</a>
        <input type="email" id="email" placeholder="Enter your email"><textarea id="other"></textarea>`);
    });
    srv.listen(0, '127.0.0.1', () => resolve({ srv, base: `http://127.0.0.1:${srv.address().port}/new`, gem: `http://127.0.0.1:${srv.address().port}/gemini/app` }));
  });
}

async function chatFlow() {
  console.log('\n3. Ask Theo: Claude or Gemini answers right in the window (no key, no paid account)');
  // an encrypted key left by Theo 2.0, and a ChatGPT sign-in left by 2.3, are removed on start
  fs.writeFileSync(path.join(DATA, 'ai-key.bin'), 'old-encrypted-key');
  fs.mkdirSync(path.join(DATA, 'Partitions', 'chatgpt'), { recursive: true });
  fs.writeFileSync(path.join(DATA, 'Partitions', 'chatgpt', 'Cookies'), 'old');
  const fake = await startFakeClaude();
  let app = await launch({ THEO_CLAUDE_URL: fake.base, THEO_GEMINI_URL: fake.gem });
  check(!fs.existsSync(path.join(DATA, 'ai-key.bin')), 'an API key saved by an older version is deleted');
  check(!fs.existsSync(path.join(DATA, 'Partitions', 'chatgpt')), 'a ChatGPT sign-in saved by 2.3 is deleted');
  await menu(app, ['Ask Theo']);
  let cp = await win(app, 'chat.html', '[data-t=input]');
  check((await cp.locator('input[type=password]').count()) === 0, 'no API key setup: the question box is ready straight away');
  check(/free account works/i.test(await cp.textContent('body')), 'says a free account works');
  check(/goes to Anthropic through your own account/.test(await cp.textContent('[data-t=privacy]')), 'explains where the question goes');
  check(await cp.isDisabled('[data-t=ask]'), 'Ask is disabled until something is typed');
  check(await cp.isChecked('[data-t=where-theo]'), 'by default Claude answers right in this window');
  check(!(await cp.isVisible('[data-t=recent]')) && !(await cp.isVisible('[data-t=new-question]')), 'no recent questions yet, and no Claude page showing');
  await shot(cp, '03-ask-empty');

  // Shift+Enter is a new line, not a send
  await cp.fill('[data-t=input]', 'line one');
  await cp.press('[data-t=input]', 'Shift+Enter');
  await cp.type('[data-t=input]', 'line two');
  check((await cp.inputValue('[data-t=input]')) === 'line one\nline two' && !(await main(app, () => global.__theo.siteShowing())), 'Shift+Enter adds a new line without asking');

  // Enter: Claude's page appears inside the Ask Theo window, under Theo's bar, with the question in it
  const q = 'Explain C++ pointers as if I’m ten & show an example?\nKeep it short.';
  await cp.fill('[data-t=input]', q);
  await cp.press('[data-t=input]', 'Enter');
  const cw = await win(app, '127.0.0.1', '#q');
  check(new URL(cw.url()).searchParams.get('q') === q && (await cw.inputValue('#q')) === q, 'Claude opens with the question filled in, exactly as typed');
  check(await main(app, () => global.__theo.siteShowing()), '…inside the Ask Theo window, not a new window');
  check(app.windows().filter(w => !w.isClosed() && /127\.0\.0\.1|chat\.html/.test(w.url())).length === 2 &&
    (await main(app, ({ BrowserWindow }) => BrowserWindow.getAllWindows().filter(w => /Claude/.test(w.getTitle())).length)) === 0, '…no separate Claude window anywhere');
  await checkWait(async () => cp.isVisible('[data-t=new-question]'), 'the window shows Theo’s bar with “New question” above Claude');
  const geo = await main(app, () => {
    const w = global.__theo.chatWin(), v = global.__theo.siteView();
    const [cw2, ch] = w.getContentSize(), b = v.getBounds();
    return { cw: cw2, ch, b };
  });
  check(geo.b.y > 20 && geo.b.y < 140 && geo.b.width === geo.cw && geo.b.y + geo.b.height === geo.ch, 'Claude fills the window right under the bar');
  check(geo.cw >= 700, '…and the window grows so answers are easy to read');
  check((await main(app, () => global.__theo.opened.length)) === 0, '…and nothing opens in the browser');
  await checkWait(async () => (await main(app, ({ clipboard }) => clipboard.readText())) === q, 'the question is also copied, to paste with Ctrl+V', 3000);
  check(await main(app, () => global.__theo.cat.thinking), 'Theo shows his thinking dots as he hands it over');
  await checkWait(async () => !(await main(app, () => global.__theo.cat.thinking)), '…and goes back to normal', 6000);
  const sandboxed = await main(app, () => {
    const p = global.__theo.siteView().webContents.getLastWebPreferences();
    return p.sandbox === true && p.contextIsolation === true && !p.nodeIntegration && !p.preload;
  });
  check(sandboxed, 'Claude’s page is sandboxed and has no access to Theo');
  await shot(cp, '04-ask-claude-inside');

  // only Claude pages stay inside; other links go to the browser
  await cw.click('#chat');
  await checkWait(async () => cw.url().includes('/chat/42'), 'Claude’s own pages open inside the window');
  await cw.evaluate(() => document.getElementById('away').click()); // Theo blocks this navigation, so don't wait for it
  await checkWait(async () => (await main(app, () => global.__theo.opened.slice())).includes('https://example.com/docs'), 'a link to another site opens in the browser');
  check(cw.url().includes('/chat/42'), '…and Claude stays in the window');
  await cw.evaluate(() => document.getElementById('popup').click());
  await checkWait(async () => (await main(app, () => global.__theo.opened.slice())).includes('https://example.com/popup'), 'a new-tab link to another site opens in the browser too');
  check(app.windows().filter(w => !w.isClosed() && w.url().includes('example.com')).length === 0, '…and no stray window appears');

  // Google sign-in: no error, straight to email sign-in
  await cw.evaluate(() => document.getElementById('google').click());
  await checkWait(async () => (await main(app, () => global.__theo.hintsShown.length)) >= 1, 'Continue with Google: Theo asks to sign in with email instead (no error box)');
  await checkWait(async () => /sign in with your email/i.test(await cp.textContent('[data-t=hint]')) && await cp.isVisible('[data-t=hint]'), '…shown as a tip in Theo’s bar');
  await checkWait(async () => (await cw.evaluate(() => document.activeElement && document.activeElement.id)) === 'email', '…with the cursor already in the email box');
  check(cw.url().includes('127.0.0.1') && !(await main(app, () => global.__theo.opened.some(u => u.includes('google')))), '…staying on Claude’s sign-in page; Google doesn’t open anywhere');
  await cw.evaluate(() => document.getElementById('google-popup').click());
  await checkWait(async () => (await main(app, () => global.__theo.hintsShown.length)) >= 2, 'the Google pop-up button gets the same email tip');
  await shot(cp, '05-ask-google-email');

  // Open in browser: the same conversation in the normal browser
  await cp.click('[data-t=site-browser]');
  await checkWait(async () => (await main(app, () => global.__theo.opened.at(-1) || '')).includes('/chat/42'), '“Open in browser” opens this Claude conversation in the browser');

  // New question: back to the question box; the next question uses the same Claude page
  await cp.click('[data-t=new-question]');
  await checkWait(async () => !(await main(app, () => global.__theo.siteShowing())) && await cp.isVisible('[data-t=input]'), '“New question” goes back to the question box');
  check(!(await cp.isVisible('[data-t=hint]')), '…and the tip goes away');
  await cp.fill('[data-t=input]', 'What is a reference?');
  await cp.click('[data-t=ask]');
  await checkWait(async () => (await main(app, () => global.__theo.siteShowing())) && (await cw.inputValue('#q').catch(() => '')) === 'What is a reference?', 'the next question shows in the same place');

  await cp.click('[data-t=new-question]');
  check(!/chatgpt/i.test(await cp.textContent('body')), 'no ChatGPT option any more');

  // Gemini: the other choice, also answering right here (without signing in)
  check(await cp.isChecked('[data-t=use-claude]') && (await cp.textContent('[data-t=ask]')) === 'Ask Claude', 'Claude is the default; Gemini is the other choice');
  await cp.check('[data-t=use-gemini]');
  await checkWait(async () => (await main(app, () => global.__theo.settings().assistant)) === 'gemini', 'choosing Gemini is remembered');
  check((await cp.textContent('[data-t=ask]')) === 'Ask Gemini' && (await cp.textContent('[data-t=privacy]')).includes('goes to Google') &&
    /works here without signing in/.test(await cp.textContent('[data-t=privacy]')), '…and the window says Gemini / Google, no sign-in needed');
  await cp.fill('[data-t=input]', 'Plan my week');
  await cp.press('[data-t=input]', 'Enter');
  const gw = await win(app, '/gemini/', '#gem');
  check(await main(app, () => global.__theo.siteShowing() && global.__theo.siteId() === 'gemini'), 'Gemini opens inside the Ask Theo window too');
  await checkWait(async () => (await gw.evaluate(() => document.getElementById('gem').innerText.trim())) === 'Plan my week', 'Theo pastes the question into Gemini’s box for you', 15000);
  await checkWait(async () => /press Enter to send/i.test(await cp.textContent('[data-t=hint]')), '…and the bar says to press Enter to send it');
  check(await main(app, ({ session }) => global.__theo.siteView().webContents.session === session.fromPartition('persist:gemini')), '…with its own separate sign-in storage');
  await gw.evaluate(() => document.getElementById('google').click());
  await checkWait(async () => /keep using Gemini here without signing in/.test(await cp.textContent('[data-t=hint]')), 'Google sign-in in Gemini: a tip (use it signed out, or the browser), no error');
  check(!(await main(app, () => global.__theo.opened.some(u => u.includes('google.com')))), '…and Google’s sign-in doesn’t open anywhere');
  await gw.evaluate(() => document.getElementById('away').click());
  await checkWait(async () => (await main(app, () => global.__theo.opened.filter(u => u === 'https://example.com/docs').length)) >= 2, 'other links from Gemini open in the browser');
  await shot(cp, '05b-ask-gemini');
  await cp.click('[data-t=new-question]');
  await cp.check('[data-t=use-claude]');
  await checkWait(async () => (await main(app, () => global.__theo.settings().assistant)) === 'claude', 'switching back to Claude');

  // recent questions
  await checkWait(async () => (await cp.locator('[data-t=recent-item]').count()) === 3, 'recent questions are listed');
  check((await cp.locator('[data-t=recent-item]').first().getAttribute('title')) === 'Plan my week', '…newest first');
  await cp.locator('[data-t=recent-item]').nth(2).click();
  check((await cp.inputValue('[data-t=input]')) === q, 'clicking a recent question puts it back in the box');
  await shot(cp, '06-ask-recent');

  // the browser option for Claude
  await cp.check('[data-t=where-browser]');
  await checkWait(async () => (await main(app, () => global.__theo.settings().askIn)) === 'browser', 'choosing “my browser” is remembered');
  const before = await main(app, () => global.__theo.opened.length);
  await cp.press('[data-t=input]', 'Enter');
  await checkWait(async () => (await main(app, () => global.__theo.opened.length)) === before + 1, 'with “my browser” chosen, Claude opens in the browser');
  const url = new URL(await main(app, () => global.__theo.opened.at(-1)));
  check(url.searchParams.get('q') === q, '…filled in, exactly as typed');
  check(/Opened Claude in your browser/.test(await cp.textContent('[data-t=msg]')), '…and Ask Theo says so');

  // a very long question opens an empty chat and relies on the clipboard
  const long = 'Please review this:\n' + 'int x = 0; '.repeat(800);
  await cp.fill('[data-t=input]', long);
  await cp.click('[data-t=ask]');
  await checkWait(async () => (await main(app, () => global.__theo.opened.length)) === before + 2, 'a long question still opens Claude');
  check((await main(app, () => global.__theo.opened.at(-1))) === fake.base, '…as an empty chat (too long for a link)');
  await checkWait(async () => (await main(app, ({ clipboard }) => clipboard.readText())) === long.trim(), '…with the whole question copied', 3000);
  check((await cp.textContent('[data-t=msg]')).includes('Press Ctrl+V'), '…and says to paste it');

  // signing out of Claude in Theo clears its sign-in
  await main(app, async ({ session }) => {
    await session.fromPartition('persist:claude').cookies.set({ url: 'https://claude.ai', name: 'sessionKey', value: 'pretend' });
  });
  await cp.click('[data-t=sign-out]');
  await checkWait(async () => (await main(app, async ({ session }) => (await session.fromPartition('persist:claude').cookies.get({})).length)) === 0, 'Sign out of Claude in Theo clears its sign-in');
  check(!(await main(app, () => !!global.__theo.siteView())), '…and closes Claude’s page');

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
  app = await launch({ THEO_CLAUDE_URL: fake.base, THEO_GEMINI_URL: fake.gem });
  await menu(app, ['Ask Theo']);
  cp = await win(app, 'chat.html', '[data-t=input]');
  await checkWait(async () => (await cp.locator('[data-t=recent-item]').count()) === 4, 'recent questions are kept after Theo restarts');
  check(await cp.isChecked('[data-t=where-browser]'), '…and so is the “my browser” choice');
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
