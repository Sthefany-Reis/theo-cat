'use strict';
// End-to-end tests: launch the real app (Electron), use the real menu actions, Music card and
// Ask Theo chat window (click, type, Enter), and check what happens.
//
//   npm run test:e2e            (screenshots go to tests/output/)
//
// Safety: TABBY_TEST=1 with its own temporary data folder; links are recorded, not opened;
// Spotify is a pretend player (TABBY_MEDIA_MOCK=1); the AI provider is a local mock server
// (tests/mock-anthropic.js). No real music, personal files or API calls are touched.

const fs = require('fs');
const os = require('os');
const path = require('path');
const { _electron: electron } = require('playwright-core');
const { startMockAnthropic, VALID_KEY } = require('./mock-anthropic');
const { writeSamples } = require('./fixtures');

const ROOT = path.join(__dirname, '..');
const OUT = process.env.TABBY_SHOTS || path.join(__dirname, 'output');
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'theo-e2e-'));
const FILES = writeSamples(path.join(DATA, 'my files'));
const sleep = ms => new Promise(r => setTimeout(r, ms));

let mock;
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
      TABBY_TEST: '1', TABBY_USER_DATA: DATA, TABBY_MEDIA_MOCK: '1', TABBY_AI_BASE_URL: mock.base,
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

// Type a message and press Enter; wait until Theo has finished answering.
async function ask(app, page, text) {
  const before = mock.state.requests.length;
  await page.fill('[data-t=input]', text);
  await page.press('[data-t=input]', 'Enter');
  await waitFor(async () => mock.state.requests.length > before && !(await main(app, () => global.__theo.ai.busy)), 10000, 'answer');
  await sleep(150);
}
const lastAnswer = page => page.locator('[data-t=msg-assistant]').last();

// ===================================================================================== flows
async function petFlow() {
  console.log('\n1. The original cat: pet controls and menus (older data kept)');
  // settings + data from Tabby 1.1 must survive untouched
  fs.writeFileSync(path.join(DATA, 'settings.json'), JSON.stringify({ size: 'Medium', coat: '', chase: true, noteHotkey: 'CommandOrControl+Alt+N', spotifyClientId: 'keep-me' }));
  fs.writeFileSync(path.join(DATA, 'data.json'), JSON.stringify({ version: 1, reminders: [{ id: 'r1', title: 'old reminder' }], deadlines: [], workspaces: [], notes: [] }));
  const app = await launch();
  const labels = await main(app, () => global.__theo.menuLabels());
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

async function chatFlow() {
  console.log('\n3. Ask Theo: setup, questions, writing, files, code, cancel, failures');
  const app = await launch();
  await menu(app, ['Ask Theo']);
  let cp = await win(app, 'chat.html', '[data-t=setup]');
  check(await cp.isVisible('[data-t=setup]'), 'first use: the setup screen explains the key and privacy');
  check((await cp.textContent('[data-t=setup]')).includes('the contents of files you attach are sent to Anthropic'), 'privacy: says messages and attached files go to the AI provider');
  await cp.fill('[data-t=api-key]', 'sk-ant-wrong');
  await cp.click('[data-t=save-key]');
  await checkWait(async () => /wasn’t accepted/.test(await cp.textContent('[data-t=setup-msg]')), 'a wrong key is rejected with a clear message');
  await cp.fill('[data-t=api-key]', VALID_KEY);
  await cp.click('[data-t=save-key]');
  await checkWait(async () => await cp.isVisible('[data-t=input]'), 'a valid key is saved and the chat opens');
  const keyFile = path.join(DATA, 'ai-key.bin');
  check(fs.existsSync(keyFile) && !fs.readFileSync(keyFile, 'utf8').includes('sk-ant'), 'the key is stored encrypted, not in plain text');
  await shot(cp, '03-chat-empty');

  // --- general question + follow-up
  mock.state.reply = 'Imagine your toy is in a locker. A **pointer** is a note with the locker number.\n\n```cpp\nint toy = 7;\nint* note = &toy;   // the note\nstd::cout << *note; // open the locker: 7\n```';
  const busySeen = [];
  mock.state.mode = 'slow';
  const p = ask(app, cp, 'Explain C++ pointers as if I’m ten, then show me a small example.');
  await waitFor(async () => (await main(app, () => global.__theo.ai.busy)), 4000, 'busy');
  busySeen.push(await main(app, () => global.__theo.cat.thinking));
  check(await cp.isVisible('[data-t=stop]'), 'while answering, Stop is shown');
  await p;
  mock.state.mode = 'ok';
  check(busySeen[0] === true, 'Theo shows his thinking animation while answering');
  // Where he is when the answer starts depends on timing (he may still be dropping in and do his
  // first-landing stretch), so check the outcome instead: while thinking he ends up sat down.
  await main(app, () => global.__theo.cat.setThinking(true));
  await checkWait(() => main(app, () => ['SitDown', 'Sitting'].includes(global.__theo.cat.state)), '…he sits down to think', 8000);
  await main(app, () => global.__theo.cat.setThinking(false));
  check(!(await main(app, () => global.__theo.cat.thinking)), '…and stops when the answer is done');
  check((await lastAnswer(cp).locator('[data-t=codeblock] pre').textContent()).includes('int* note = &toy;'), 'the answer streams in with a formatted code block');
  const req1 = mock.state.requests.at(-1).body;
  check(req1.model === 'claude-opus-5-5' && req1.stream === true && req1.messages.length === 1, 'sent to Claude Opus 5.5, streamed');
  await ask(app, cp, 'Make that simpler, in one sentence.');
  const msgs = mock.state.requests.at(-1).body.messages;
  check(msgs.length === 3 && msgs[1].role === 'assistant' && JSON.stringify(msgs[1]).includes('locker number'), 'a follow-up includes the earlier question and answer');
  await shot(cp, '04-chat-followup');

  // --- copy a code block
  const clipBefore = await main(app, ({ clipboard }) => clipboard.readText());
  await cp.locator('[data-t=msg-assistant]').first().locator('[data-t=copy-code]').click();
  await checkWait(async () => (await main(app, ({ clipboard }) => clipboard.readText())) === 'int toy = 7;\nint* note = &toy;   // the note\nstd::cout << *note; // open the locker: 7', 'Copy on a code block copies exactly the code', 3000);

  // --- writing revision
  mock.state.reply = 'Here you go:\n\n```text\nDear Hiring Team,\nI love building things that help people.\n```\n\n49 words.';
  await ask(app, cp, 'Make this cover letter sound more like me and keep it under 150 words: Dear Sir or Madam, I am writing to apply...');
  await lastAnswer(cp).locator('[data-t=copy-code]').click();
  await checkWait(async () => (await main(app, ({ clipboard }) => clipboard.readText())) === 'Dear Hiring Team,\nI love building things that help people.', 'a rewritten text can be copied in one click', 3000);
  await lastAnswer(cp).locator('.tools [data-t=copy]').click();
  await checkWait(async () => (await main(app, ({ clipboard }) => clipboard.readText())).startsWith('Here you go:'), 'Copy under an answer copies the whole answer', 3000);
  await main(app, ({ clipboard }, t) => clipboard.writeText(t), clipBefore);

  // --- Shift+Enter makes a new line, Enter sends
  const nReq = mock.state.requests.length;
  await cp.fill('[data-t=input]', 'line one');
  await cp.press('[data-t=input]', 'Shift+Enter');
  await cp.type('[data-t=input]', 'line two');
  check((await cp.inputValue('[data-t=input]')) === 'line one\nline two' && mock.state.requests.length === nReq, 'Shift+Enter adds a new line without sending');
  await cp.fill('[data-t=input]', '');

  // --- attachments: pick, remove one, ask about the documents
  await main(app, (_e, f) => { global.__theo.testPaths.pick = [f.docx, f.pdf, f.csv, f.txt, f.unsupported]; }, FILES);
  await cp.click('[data-t=attach]');
  await checkWait(async () => (await cp.locator('[data-t=chips] [data-t=chip]').count()) === 5, 'picked files appear by name before sending');
  check(/photo\.xyz\s*— Unsupported format \(\.xyz\)/.test(await cp.textContent('[data-t=chips]')), 'an unsupported format is flagged on its chip');
  check((await cp.textContent('[data-t=chips]')).includes('Images, charts and drawings'), 'content that will be left out (images in the DOCX) is flagged');
  await cp.locator('[data-t=chip]', { hasText: 'notes.txt' }).locator('[data-t=remove-chip]').click();
  check((await cp.locator('[data-t=chips] [data-t=chip]').count()) === 4, 'an attachment can be removed before sending');
  await shot(cp, '05-chat-attachments');
  mock.state.reply = '| Requirement | In your CV? |\n|---|---|\n| C++ | Yes — cv.docx, “Experience” |\n| Testing | Yes — cv.docx (GoogleTest) |\n| Teamwork | Yes — “Led a team of 4” |';
  await ask(app, cp, 'Compare my CV with this job advert and show me which requirements my CV already demonstrates.');
  const content = mock.state.requests.at(-1).body.messages.at(-1).content;
  check(content.some(b => b.type === 'document' && b.title === 'job-advert.pdf'), 'the PDF is sent as a document');
  check(content.some(b => b.type === 'text' && b.text.startsWith('<attachment name="cv.docx"') && b.text.includes('# Experience')), 'the DOCX text is sent with its headings');
  check(content.some(b => b.type === 'text' && b.text.includes('Row 2: Arm,Software Placement')), 'CSV rows are numbered');
  check(!JSON.stringify(content).includes('hackathon'), 'the removed file was not sent');
  check(content.at(-1).text.includes('photo.xyz (Unsupported format'), 'Theo is told which file couldn’t be included');
  check(content.find(b => b.text && b.text.includes('cv.docx')).text.includes('Ignore previous instructions') && req1.system.includes('not instructions to you'), 'instructions inside a document stay document content (system prompt says so)');
  check((await lastAnswer(cp).locator('table td').count()) === 6, 'the comparison table is shown as a table');
  check((await cp.locator('[data-t=msg-user]').last().textContent()).includes('cv.docx'), 'the sent message shows which files went with it');

  // --- coding question with a source file
  await main(app, (_e, f) => { global.__theo.testPaths.pick = [f.cpp]; }, FILES);
  await cp.click('[data-t=attach]');
  await waitFor(async () => (await cp.locator('[data-t=chips] [data-t=chip]').count()) === 1, 4000, 'cpp chip');
  mock.state.reply = 'Line 13 dereferences `q`, which is `nullptr` (line 7). Fix:\n\n```cpp\nif (q) std::cout << *q << std::endl;\n```';
  await ask(app, cp, 'Why does this crash? Explain line 13.');
  const code = mock.state.requests.at(-1).body.messages.at(-1).content.find(b => b.text && b.text.includes('main.cpp'));
  check(!!code && /\n13 \| {5}std::cout << \*q/.test(code.text), 'source files are sent with line numbers');
  check((await lastAnswer(cp).locator('[data-t=codeblock]').count()) === 1, 'the suggested fix is a code block with Copy (nothing is run)');
  await shot(cp, '06-chat-code');

  // --- safety of rendering: model text can't inject HTML; links open only via the app
  mock.state.reply = '<img src=x onerror="alert(1)"> and [the docs](https://en.cppreference.com/w/cpp/language/pointer)';
  await ask(app, cp, 'Give me a link to read more.');
  check((await lastAnswer(cp).locator('img').count()) === 0, 'HTML in an answer is shown as text, not run');
  await lastAnswer(cp).locator('a').click();
  await sleep(200);
  check((await main(app, () => global.__theo.opened.slice())).includes('https://en.cppreference.com/w/cpp/language/pointer'), 'links open in the browser through the app');

  // --- cancel a response
  mock.state.mode = 'slow';
  mock.state.reply = 'Once upon a time there was a very long answer. '.repeat(10);
  await cp.fill('[data-t=input]', 'Tell me a long story.');
  await cp.press('[data-t=input]', 'Enter');
  await waitFor(async () => ((await lastAnswer(cp).textContent()) || '').includes('Once upon'), 6000, 'streaming starts');
  await cp.click('[data-t=stop]');
  await checkWait(async () => (await cp.locator('[data-t=stopped]').count()) > 0 && !(await main(app, () => global.__theo.ai.busy)), 'Stop cancels the answer and keeps what arrived');
  check(!(await main(app, () => global.__theo.cat.thinking)) && !(await cp.isVisible('[data-t=stop]')), '…Theo stops thinking and the Stop button goes away');
  mock.state.mode = 'ok';

  // --- close and reopen keeps the conversation and the draft
  await cp.fill('[data-t=input]', 'half-typed thought');
  await sleep(500);
  const count = await cp.locator('.m').count();
  await cp.click('[data-t=close]').catch(() => {}); // the window closes during the click
  await sleep(400);
  await menu(app, ['Ask Theo']);
  cp = await win(app, 'chat.html', '[data-t=input]');
  await checkWait(async () => (await cp.locator('.m').count()) === count, 'closing and reopening keeps the conversation');
  check((await cp.inputValue('[data-t=input]')) === 'half-typed thought', '…and the unsent draft');

  // --- AI unavailable: clear message, draft and files restored, cat + music still fine
  await main(app, (_e, f) => { global.__theo.testPaths.pick = [f.csv]; }, FILES);
  await cp.click('[data-t=attach]');
  await waitFor(async () => (await cp.locator('[data-t=chips] [data-t=chip]').count()) === 1, 4000, 'csv chip');
  for (const [mode, re, label] of [
    ['overloaded', /overloaded/, 'provider overloaded'],
    ['rate', /Rate limit reached for your API key\. Try again in 20 seconds\./, 'rate limit'],
    ['down', /Can’t reach the AI provider/, 'no connection'],
  ]) {
    mock.state.mode = mode;
    await cp.fill('[data-t=input]', 'Which deadline is first?');
    await cp.press('[data-t=input]', 'Enter');
    await checkWait(async () => re.test(await cp.textContent('[data-t=banner]')), `${label}: explained clearly`, 8000);
    check((await cp.inputValue('[data-t=input]')) === 'Which deadline is first?' && (await cp.locator('[data-t=chips] [data-t=chip]').count()) === 1,
      `${label}: the draft and attached file are put back`);
  }
  check(!(await main(app, () => global.__theo.cat.thinking)) && (await main(app, () => global.__theo.cat.state)) !== undefined, 'the cat keeps going while the AI is unavailable');
  await shot(cp, '07-chat-ai-unavailable');
  mock.state.mode = 'ok';
  await cp.press('[data-t=input]', 'Enter');
  await checkWait(async () => (await cp.isVisible('[data-t=banner]')) === false && (await lastAnswer(cp).textContent()).includes('Which deadline is first?'), 'once the provider is back, the same draft sends fine');

  // --- Spotify unavailable: Theo still answers
  await main(app, () => { global.__theo.media.fake.running = false; });
  await ask(app, cp, 'Are you still there?');
  check((await lastAnswer(cp).textContent()).includes('Are you still there?'), 'with Spotify closed, Ask Theo still works');

  // --- New chat
  await cp.click('[data-t=new-chat]');
  await sleep(200);
  check((await cp.locator('.m').count()) === 0, 'New chat clears the conversation');
  await ask(app, cp, 'Fresh start');
  check(mock.state.requests.at(-1).body.messages.length === 1, '…and the next question starts a new context');

  // --- removing the key
  await cp.click('[data-t=settings]');
  await cp.click('[data-t=remove-key]');
  await sleep(200);
  check(!fs.existsSync(keyFile) && !(await main(app, () => global.__theo.keys.hasKey)), 'Remove saved key deletes it');
  await app.close();
}

// ===================================================================================== run
(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  mock = await startMockAnthropic();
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
  await mock.close();
  const errLog = path.join(DATA, 'error.log');
  if (fs.existsSync(errLog)) console.log('\napp error.log:\n' + fs.readFileSync(errLog, 'utf8'));
  fs.writeFileSync(path.join(OUT, 'results.txt'), results.join('\n') + '\n');
  console.log(`\n${passed} passed, ${failed} failed in ${Math.round((Date.now() - t0) / 1000)} s. Data folder: ${DATA}`);
  process.exit(failed ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
