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
  let app = await launch({ THEO_GEMINI_API: mock.base });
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
  for (const [mode, re, label] of [['rate', /free limit is used up/, 'the free limit'], ['down', /busy or having trouble/, 'Gemini being down']]) {
    mock.state.mode = mode;
    await cp.fill('[data-t=input]', 'Which deadline is first?');
    await cp.press('[data-t=input]', 'Enter');
    await checkWait(async () => re.test(await cp.textContent('[data-t=banner]')) && await cp.isVisible('[data-t=banner]'), `${label}: explained clearly`);
    check((await cp.inputValue('[data-t=input]')) === 'Which deadline is first?', '…and your question is put back in the box');
  }
  mock.state.mode = 'ok';
  mock.state.reply = 'The Arm one, on 5 December.';
  await cp.press('[data-t=input]', 'Enter');
  await checkWait(async () => (await cp.locator('[data-t=msg-assistant]').last().textContent()).includes('5 December') && !(await cp.isVisible('[data-t=banner]')), 'once it works again, the same question sends fine');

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
  await cp.locator('[data-t=recent-item]').first().click();
  check((await cp.inputValue('[data-t=input]')) === 'Which deadline is first?', 'clicking one puts it back in the box');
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
