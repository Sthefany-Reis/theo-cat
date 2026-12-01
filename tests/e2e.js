'use strict';
// End-to-end tests: launch the real app (Electron), drive the real panels (click, type, Enter),
// restart it, and check what was saved, shown and opened.
//
//   npm run test:e2e            (screenshots go to tests/output/)
//
// Safety: runs with its own temporary data folder (TABBY_USER_DATA) and TABBY_TEST=1, in which
// links/files/apps are recorded instead of really opened, OS toasts are recorded instead of shown,
// and Spotify is a local mock (tests/mock-spotify.js). Your real Tabby data is never touched.

const fs = require('fs');
const os = require('os');
const path = require('path');
const { _electron: electron } = require('playwright-core');
const T = require('../src/shared/time');
const { startMockSpotify } = require('./mock-spotify');

const ROOT = path.join(__dirname, '..');
const OUT = process.env.TABBY_SHOTS || path.join(__dirname, 'output');
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'tabby-e2e-'));
const sleep = ms => new Promise(r => setTimeout(r, ms));
const MIN = 60000;

let mock;
let passed = 0, failed = 0;
const results = [];
function check(cond, label) {
  results.push((cond ? 'PASS ' : 'FAIL ') + label);
  console.log((cond ? '  \u2713 ' : '  \u2717 ') + label);
  cond ? passed++ : failed++;
}
async function waitFor(fn, ms = 8000, label = 'condition') {
  const end = Date.now() + ms;
  let last;
  while (Date.now() < end) { try { last = await fn(); if (last) return last; } catch (e) { last = e; } await sleep(100); }
  throw new Error('Timed out waiting for ' + label + (last instanceof Error ? ': ' + last.message : ''));
}

async function launch(extraEnv = {}) {
  const app = await electron.launch({
    args: [ROOT], cwd: ROOT, timeout: 30000,
    env: Object.assign({}, process.env, {
      TABBY_TEST: '1', TABBY_USER_DATA: DATA, TABBY_MEDIA_MOCK: '1',
      TABBY_SPOTIFY_ACCOUNTS: mock.base, TABBY_SPOTIFY_API: mock.base + '/v1',
    }, extraEnv),
  });
  await waitFor(() => app.evaluate(() => !!(global.__tabby && global.__tabby.missedAtStart !== undefined)), 20000, 'app start');
  return app;
}
const main = (app, fn, arg) => app.evaluate(fn, arg);
const menu = (app, labels) => main(app, (_e, l) => global.__tabby.clickMenu(l), labels);
const data = async app => { await main(app, () => global.__tabby.store.saveNow()); return JSON.parse(fs.readFileSync(path.join(DATA, 'data.json'), 'utf8')); };
const opened = app => main(app, () => global.__tabby.opened.slice());
const toasts = app => main(app, () => global.__tabby.notifier.sent.slice());

// the panel window for a view (?view=name), once its content is rendered
async function panel(app, view, selector = '#card') {
  const page = await waitFor(() => app.windows().find(w => !w.isClosed() && w.url().includes('view=' + view)), 8000, 'panel ' + view);
  await page.waitForSelector(selector, { timeout: 8000 });
  return page;
}
const shot = (page, name) => page.screenshot({ path: path.join(OUT, name + '.png') }).catch(() => {});
const text = (page, sel) => page.textContent(sel);

// ===================================================================================== flows
async function reminderFlow() {
  console.log('\n1. Placement reminder with a job link \u2192 restart \u2192 snooze \u2192 open \u2192 done');
  const JOB = 'https://careers.example.com/jobs/12345-software-engineering-placement';
  let app = await launch();

  // "Remind me about this" picks up a copied link (the user's clipboard is restored afterwards)
  const savedClip = await main(app, ({ clipboard }) => clipboard.readText());
  await main(app, ({ clipboard }, t) => clipboard.writeText(t), JOB);
  await menu(app, ['Remind me about this']);
  let p = await panel(app, 'reminder', '[data-t=title]');
  await main(app, ({ clipboard }, t) => clipboard.writeText(t), savedClip);
  check((await p.inputValue('[data-t=link]')) === JOB, 'copied job link is pre-filled in the reminder form');

  await p.fill('[data-t=title]', 'Apply: Software Engineering placement');
  await p.click('[data-t=preset-in30]');
  const expected = [0, 1].map(k => T.fmtFull(Math.ceil((Date.now() + 30 * MIN) / MIN) * MIN + (k - 1) * MIN));
  const scheduled = await text(p, '[data-t=scheduled]');
  check(expected.some(e => scheduled === e) || T.fmtFull(Math.ceil((Date.now() + 30 * MIN) / MIN) * MIN) === scheduled,
    `"In 30 minutes" shows the exact time before saving (${scheduled})`);
  check(/^\w{3} \d{2}\/\d{2}\/\d{4} \d{2}:\d{2}$/.test(scheduled), 'time shown as UK DD/MM/YYYY, 24-hour');
  await p.fill('[data-t=time]', '25:00');
  check((await text(p, '[data-t=preview]')).includes('24-hour HH:MM'), 'invalid time is explained (25:00)');
  await p.click('[data-t=preset-in30]');
  await shot(p, '01-reminder-form');
  await p.click('[data-t=save]');
  await p.waitForSelector('[data-t=msg]');
  check((await text(p, '[data-t=msg]')).startsWith('Saved'), 'reminder saved with confirmation');
  let d = await data(app);
  const r = d.reminders[0];
  check(d.reminders.length === 1 && r.link && r.link.target === JOB && r.link.type === 'url', 'reminder stored locally with the job link');
  await app.close();

  // restart 31 minutes later -> it was due while Tabby was closed -> shown once as "missed"
  app = await launch({ TABBY_CLOCK_OFFSET: String(31 * MIN) });
  const missed = await main(app, () => global.__tabby.missedAtStart);
  check(missed.length === 1 && missed[0] === r.id, 'after restart the reminder is detected as missed');
  p = await panel(app, 'alert', '[data-t=reminder]');
  check((await text(p, 'h1')).includes('Missed while Tabby was away'), 'missed reminder shown in a non-focus panel');
  check(!(await main(app, ({ BrowserWindow }) => BrowserWindow.getAllWindows().find(w => w.webContents.getURL().includes('view=alert')).isFocusable())), 'alert panel cannot take keyboard focus');
  await shot(p, '02-missed-alert');

  // Snooze from the panel
  await p.click('[data-t=snooze]');
  d = await data(app);
  const sn = d.reminders[0];
  check(sn.status === 'pending' && sn.snoozedUntil && Math.abs(sn.snoozedUntil - (T.now() + 31 * MIN + 10 * MIN)) < 5000, 'Snooze 10 min reschedules it');

  // 11 minutes later it fires again: Windows toast with Open / Snooze / Done
  await main(app, (_e, ms) => global.__tabby.setClock(ms), 42 * MIN);
  const ts = await waitFor(async () => (await toasts(app)).filter(t => t.kind === 'reminder'), 4000, 'toast');
  const xml = ts[ts.length - 1].xml;
  check(/content="Open"/.test(xml) && /content="Snooze 10 min"/.test(xml) && /content="Done"/.test(xml), 'Windows toast built with Open, Snooze and Done buttons');
  check(xml.includes('action=open&amp;id=' + r.id), 'toast buttons carry the reminder id (works after restart)');

  // press "Open" on the toast: the same handler Windows calls
  await main(app, (_e, id) => global.__tabby.notifier.handleActivation({ type: 'action', arguments: 'action=open&id=' + id }), r.id);
  await sleep(300);
  check((await opened(app)).some(o => o.target === JOB), 'toast "Open" opens the job link');

  p = await panel(app, 'alert', '[data-t=reminder]');
  await p.click('[data-t=open]');
  await sleep(200);
  check((await opened(app)).filter(o => o.target === JOB).length >= 2, 'panel "Open" opens the job link');
  await p.click('[data-t=done]');
  d = await data(app);
  check(d.reminders[0].status === 'done', 'Done marks the reminder complete');
  await app.close();

  app = await launch({ TABBY_CLOCK_OFFSET: String(60 * MIN) });
  check((await main(app, () => global.__tabby.missedAtStart)).length === 0, 'after another restart, nothing is shown again');
  await app.close();
}

async function deadlinesFlow() {
  console.log('\n2. What\u2019s due next? (add, order, overdue, filter, complete, remind from a deadline)');
  const app = await launch();
  await menu(app, ['What\u2019s due next?']);
  let p = await panel(app, 'deadlines', '[data-t=add]');
  const day = 86400000;
  const add = async (o) => {
    await p.click('[data-t=add]');
    await p.waitForSelector('[data-t=title]');
    await p.fill('[data-t=title]', o.title);
    await p.click('[data-t=kind-' + o.kind + ']');
    await p.fill('[data-t=group]', o.group);
    await p.fill('[data-t=date]', T.fmtDate(T.now() + o.inDays * day));
    await p.fill('[data-t=time]', o.time || '14:00');
    if (o.next) await p.fill('[data-t=next]', o.next);
    if (o.link) await p.fill('[data-t=link]', o.link);
    await p.click('[data-t=save]');
    await p.waitForSelector('[data-t=add]');
  };
  await add({ title: 'C++ coursework', kind: 'module', group: 'C++ Programming', inDays: 3, next: 'finish testing the return-book function', link: 'https://moodle.example.ac.uk/cpp/coursework' });
  await add({ title: 'Arm \u2014 online application', kind: 'placement', group: 'Arm', inDays: 6, next: 'tailor CV to the job spec', link: 'https://careers.example.com/arm' });
  await add({ title: 'Databases lab report', kind: 'module', group: 'Databases', inDays: -2, next: 'write the conclusion' });
  await add({ title: 'Sky \u2014 video interview', kind: 'placement', group: 'Sky', inDays: 10 });
  const top = await p.$$eval('[data-t=next3] [data-t=deadline] .t', els => els.map(e => e.textContent));
  check(top.length === 3 && top[0].includes('Databases') && top[1].includes('C++') && top[2].includes('Arm'), 'next three in date order (overdue first): ' + top.map(t => t.replace(/OVERDUE/, '')).join(' | '));
  check(await p.$('[data-t=next3] [data-t=overdue]') != null, 'overdue item clearly marked');
  check((await text(p, '[data-t=next3]')).includes('Next: finish testing the return-book function'), 'next action shown');
  await shot(p, '03-deadlines');

  await p.click('[data-t=filter-placement]');
  let rows = await p.$$eval('[data-t=all-list] [data-t=deadline-row] .t', els => els.map(e => e.textContent));
  check(rows.length === 2 && rows.every(t => /Arm|Sky/.test(t)), 'filter: placement applications only');
  await p.click('[data-t=filter-module]');
  await p.selectOption('[data-t=filter-group]', 'C++ Programming');
  rows = await p.$$eval('[data-t=all-list] [data-t=deadline-row] .t', els => els.map(e => e.textContent));
  check(rows.length === 1 && rows[0] === 'C++ coursework', 'filter: one module');
  await p.click('[data-t=filter-all]');

  // edit
  const cpp = (await data(app)).deadlines.find(x => x.title === 'C++ coursework');
  await p.click(`[data-t=next3] [data-id="${cpp.id}"] [data-t=edit]`);
  await p.fill('[data-t=next]', 'finish testing the return-book function and update the report');
  await p.click('[data-t=save]');
  await p.waitForSelector('[data-t=add]');
  check((await data(app)).deadlines.find(x => x.id === cpp.id).nextAction.endsWith('update the report'), 'edit a deadline');

  // reminder straight from the deadline: nothing typed twice
  await p.click(`[data-t=next3] [data-id="${cpp.id}"] [data-t=remind]`);
  const rp = await panel(app, 'reminder', '[data-t=title]');
  const title = await rp.inputValue('[data-t=title]');
  check(title === 'C++ coursework \u2014 finish testing the return-book function and update the report', 'reminder pre-filled from the deadline: ' + title);
  check((await rp.inputValue('[data-t=link]')) === 'https://moodle.example.ac.uk/cpp/coursework', 'reminder pre-filled with the deadline link');
  check((await rp.inputValue('[data-t=date]')) === T.fmtDate(T.atLocal(cpp.due, -1, 9, 0)) && (await rp.inputValue('[data-t=time]')) === '09:00', 'suggested time: the day before at 09:00');
  await shot(rp, '04-reminder-from-deadline');
  await rp.click('[data-t=save]');
  await rp.waitForSelector('[data-t=msg]');
  const dd = await data(app);
  const linked = dd.deadlines.find(x => x.id === cpp.id).reminderId;
  check(linked && dd.reminders.find(r => r.id === linked && r.deadlineId === cpp.id), 'reminder linked to the deadline');
  p = await panel(app, 'deadlines', '[data-t=add]');
  await waitFor(async () => (await text(p, `[data-t=next3] [data-id="${cpp.id}"]`)).includes('\u23F0 Reminder'), 3000, 'reminder shown on deadline');
  check(true, 'deadline shows its reminder time');

  // complete
  const db = dd.deadlines.find(x => x.title === 'Databases lab report');
  await p.click(`[data-t=next3] [data-id="${db.id}"] [data-t=complete]`);
  await sleep(300);
  const top2 = await p.$$eval('[data-t=next3] [data-t=deadline] .t', els => els.map(e => e.textContent));
  check((await data(app)).deadlines.find(x => x.id === db.id).done && !top2.some(t => t.includes('Databases')), 'complete removes it from "due next"');
  await app.close();
}

async function workspaceFlow() {
  console.log('\n3. Workspace with handover note + Spotify playlist (disconnected, connected, errors, offline)');
  const wsDir = path.join(DATA, 'C++ Lab project');
  fs.mkdirSync(wsDir, { recursive: true });
  const brief = path.join(wsDir, 'Lab 7 brief.txt');
  fs.writeFileSync(brief, 'Lab 7: library system');
  const APP = 'C:\\Windows\\System32\\notepad.exe';
  const PLAYLIST = 'https://open.spotify.com/playlist/37i9dQZF1DX8NTLI2TtZa6?si=abc123';
  const URI = 'spotify:playlist:37i9dQZF1DX8NTLI2TtZa6';

  let app = await launch();
  await menu(app, ['Workspaces', 'Manage workspaces']);
  let p = await panel(app, 'workspaces', '[data-t=ws-new]');
  await p.click('[data-t=ws-new]');
  await p.fill('[data-t=ws-name]', 'C++ Lab');
  for (const [type, target] of [['app', APP], ['folder', wsDir], ['file', brief], ['url', 'https://moodle.example.ac.uk/cpp']]) {
    await p.click('[data-t=ws-add-' + type + ']');
    const inputs = await p.$$('[data-t=ws-item-target]');
    await inputs[inputs.length - 1].fill(target);
  }
  await p.fill('[data-t=ws-spotify]', 'not a link');
  check((await text(p, '[data-t=spotify-check]')).includes('isn\u2019t a Spotify link'), 'bad playlist link is flagged');
  await p.fill('[data-t=ws-spotify]', PLAYLIST);
  check((await text(p, '[data-t=spotify-check]')).includes('recognised'), 'playlist link recognised');
  await shot(p, '05-workspace-editor');
  await p.click('[data-t=ws-save]');
  await p.waitForSelector('[data-t=workspace]');
  const ws = (await data(app)).workspaces[0];
  check(ws.items.length === 4 && ws.spotify.uri === URI && ws.spotify.autoplay, 'workspace saved (app, folder, file, website, playlist, autoplay)');

  // --- launch while Spotify is disconnected
  await p.click('[data-t=ws-launch]');
  let lp = await panel(app, 'launched', '[data-t=launch-result]');
  let res = await lp.$$eval('[data-t=launch-result]', els => els.map(e => e.textContent));
  check(res.length === 4 && res.every(t => t.startsWith('\u2713')), 'all four items opened (' + res.join(' | ') + ')');
  let op = await opened(app);
  check([APP, wsDir, brief].every(t => op.some(o => o.target === t)) && op.some(o => o.target === 'https://moodle.example.ac.uk/cpp'), 'app, folder, file and website were each opened');
  check(op.some(o => o.target === URI) && (await text(lp, '[data-t=music-status]')).includes('Opened the playlist in Spotify'), 'disconnected: playlist handed to the Spotify app');
  check(await lp.$('[data-t=handover-shown]') == null, 'no handover note yet on first launch');
  await shot(lp, '06-launched-disconnected');

  // quick note during the session (same action as the global shortcut)
  check(await main(app, () => global.__tabby.hotkeyRegistered()), 'global quick-note shortcut registered (Ctrl+Alt+N)');
  await menu(app, ['Quick note']);
  let np = await panel(app, 'note', '[data-t=note-text]');
  check((await np.inputValue('[data-t=note-tag]')) === 'C++ Lab', 'note tagged with the current workspace');
  await np.fill('[data-t=note-text]', 'Ask about pointer arithmetic in the lab');
  await np.press('[data-t=note-text]', 'Enter');
  await waitFor(async () => (await data(app)).notes.length === 1, 3000, 'note saved');
  await sleep(700);
  check(!(await main(app, ({ BrowserWindow }) => BrowserWindow.getAllWindows().find(w => w.webContents.getURL().includes('view=note')).isVisible())), 'Enter saves the note and the box gets out of the way');

  // finish the session -> handover note
  await menu(app, ['Finish']);
  const hp = await panel(app, 'handover', '[data-t=handover-text]');
  await hp.fill('[data-t=handover-text]', 'Fix the failing return-book test, then write up results');
  await shot(hp, '07-handover');
  await hp.press('[data-t=handover-text]', 'Enter');
  await waitFor(async () => !!(await data(app)).handovers[ws.id], 3000, 'handover saved');
  check(!(await data(app)).activeSession, 'session finished');
  await app.close();

  // --- relaunch app, launch workspace: handover note shown
  app = await launch();
  await menu(app, ['Workspaces', 'Open \u201cC++ Lab\u201d']);
  lp = await panel(app, 'launched', '[data-t=handover-shown]');
  check((await text(lp, '[data-t=handover-shown]')).includes('Fix the failing return-book test'), '"Next time, start here" shown on the next launch (after a restart)');
  await shot(lp, '08-launched-with-handover');

  // --- Music panel: reads the Spotify app on this computer - no login, no Client ID
  await menu(app, ['Music']);
  const mp = await panel(app, 'music', '[data-t=now-playing]');
  await waitFor(async () => (await text(mp, '[data-t=track]')) === 'La Bachata', 6000, 'track');
  check((await text(mp, '[data-t=artist]')).startsWith('Manuel Turizo'), 'Music shows the song and artist playing in the Spotify app');
  check(!(await main(app, () => global.__tabby.spotify.connected)) && !(await main(app, () => global.__tabby.settings().spotifyClientId)), '…with no login and no Client ID');
  await mp.click('[data-t=next]');
  await waitFor(async () => (await text(mp, '[data-t=track]')) === 'Next Song', 4000, 'next song');
  await mp.click('[data-t=playpause]');
  await sleep(300);
  await mp.click('[data-t=prev]');
  await sleep(300);
  const calls = await main(app, () => global.__tabby.media.calls.slice());
  check(['next', 'toggle', 'previous'].every(c => calls.includes(c)), 'play/pause, next and previous go to the Spotify app (' + calls.join(', ') + ')');
  const clipBefore = await main(app, ({ clipboard }) => clipboard.readText());
  await mp.click('[data-t=share]');
  await mp.waitForSelector('[data-t=msg]');
  const shared = await main(app, ({ clipboard }) => clipboard.readText());
  await main(app, ({ clipboard }, t) => clipboard.writeText(t), clipBefore);
  check(shared.startsWith('\u{1F3B5} Listening to Next Song — Manuel Turizo on Spotify') && shared.includes('https://open.spotify.com/search/'), 'Share copies what you’re listening to, with a Spotify link');
  await shot(mp, '09-music-no-login');
  await main(app, () => { global.__tabby.media.fake.running = false; });
  await waitFor(async () => (await text(mp, '[data-t=track]')) === 'Spotify isn’t open', 6000, 'not running');
  check(true, 'Spotify closed: explained');
  await mp.click('[data-t=open-in-spotify]');
  await sleep(200);
  check((await opened(app)).some(o => o.target === 'spotify:'), '"Open Spotify" launches the Spotify app');
  await main(app, () => { global.__tabby.media.fake.running = true; });
  await mp.click('[data-t=close]');

  // --- optional: connect the Web API (PKCE, loopback redirect) only for playlist auto-play
  await menu(app, ['Settings']);
  const sp = await panel(app, 'settings', '[data-t=spotify-local]');
  check((await text(sp, '[data-t=spotify-local]')).includes('No login or setup needed'), 'Settings says Spotify works without login');
  await sp.click('[data-t=spotify-advanced-toggle]');
  await sp.waitForSelector('[data-t=client-id]');
  check((await text(sp, '[data-t=redirect-uri]')) === 'http://127.0.0.1:43821/callback', 'Settings shows the exact redirect URI');
  mock.state.clientId = 'abcdef0123456789abcdef0123456789';
  await sp.fill('[data-t=client-id]', mock.state.clientId);
  await sp.click('[data-t=connect]');
  const authUrl = new URL((await waitFor(async () => (await opened(app)).find(o => o.target.startsWith(mock.base + '/authorize')), 5000, 'authorize url')).target);
  const q = authUrl.searchParams;
  check(q.get('response_type') === 'code' && q.get('code_challenge_method') === 'S256' && q.get('code_challenge').length === 43 && q.get('state'), 'authorize request uses Authorization Code + PKCE (S256) with state');
  check(q.get('redirect_uri') === 'http://127.0.0.1:43821/callback' && q.get('client_id') === mock.state.clientId && !q.get('client_secret'), 'loopback redirect URI, no client secret');
  check(q.get('scope') === 'user-read-currently-playing user-read-playback-state user-modify-playback-state', 'only the needed scopes: ' + q.get('scope'));
  mock.state.challenge = q.get('code_challenge');
  // Spotify redirects the browser back to the app:
  const bad = await fetch(`http://127.0.0.1:43821/callback?code=test-code&state=WRONG`).then(r => r.status).catch(() => 0);
  check(bad === 400, 'callback with a wrong state is rejected');
  await sleep(900); // let the first sign-in listener close
  await sp.click('[data-t=connect]');
  const authUrl2 = new URL((await waitFor(async () => (await opened(app)).filter(o => o.target.startsWith(mock.base + '/authorize'))[1], 5000, 'authorize url 2')).target);
  mock.state.challenge = authUrl2.searchParams.get('code_challenge');
  const cb = await fetch(`http://127.0.0.1:43821/callback?code=test-code&state=${authUrl2.searchParams.get('state')}`).then(r => r.text());
  check(cb.includes('Spotify connected'), 'token exchange with code_verifier succeeds');
  await waitFor(() => main(app, () => global.__tabby.spotify.connected), 4000, 'connected');
  const tokenFile = path.join(DATA, 'spotify-token.bin');
  const raw = fs.readFileSync(tokenFile, 'utf8');
  check(fs.existsSync(tokenFile) && !raw.includes('access-') && !raw.includes('refresh-1'), 'tokens saved encrypted (Windows DPAPI via safeStorage), not readable in the file');
  await waitFor(async () => (await text(sp, '[data-t=spotify-status]')).includes('Auto-play connected'), 3000, 'status');
  await shot(sp, '10a-settings-autoplay-connected');

  // launch the workspace while connected: playlist starts via the Web API
  mock.state.requests = [];
  await menu(app, ['Workspaces', 'Open \u201cC++ Lab\u201d']);
  lp = await panel(app, 'launched', '[data-t=music-status]');
  await waitFor(async () => (await text(lp, '[data-t=music-status]')).includes('Playing'), 3000, 'playing');
  const play = mock.state.requests.find(r => r.method === 'PUT' && r.path === '/me/player/play');
  check(play && play.body && play.body.context_uri === URI, 'connected: PUT /me/player/play with the playlist context_uri');
  await shot(lp, '10-launched-connected');

  // optional auto-play: Spotify's documented failure cases are explained, with "Open in Spotify"
  mock.state.mode = 'premium';
  await menu(app, ['Workspaces', 'Open \u201cC++ Lab\u201d']);
  lp = await panel(app, 'launched', '[data-t=music-status]');
  await waitFor(async () => (await text(lp, '[data-t=music-status]')).includes('Premium'), 4000, 'premium msg');
  check(await lp.$('[data-t=open-in-spotify]') != null, 'auto-play on a non-Premium account: explained, offers "Open in Spotify"');
  await lp.click('[data-t=open-in-spotify]');
  await sleep(200);
  check((await opened(app)).filter(o => o.target === URI).length >= 2, '"Open in Spotify" opens the playlist in the Spotify app');
  mock.state.mode = 'nodevice';
  await menu(app, ['Workspaces', 'Open \u201cC++ Lab\u201d']);
  lp = await panel(app, 'launched', '[data-t=music-status]');
  await waitFor(async () => (await text(lp, '[data-t=music-status]')).includes('No active Spotify device'), 4000, 'nodevice msg');
  check(true, 'auto-play with no active Spotify device: explained');
  await shot(lp, '11-autoplay-error');

  // offline while connected: the rest of the workspace still opens
  mock.state.mode = 'offline';
  const before = (await opened(app)).length;
  await menu(app, ['Workspaces', 'Open \u201cC++ Lab\u201d']);
  lp = await panel(app, 'launched', '[data-t=music-status]');
  await waitFor(async () => (await text(lp, '[data-t=music-status]')).includes('Can\u2019t reach Spotify'), 5000, 'offline msg');
  res = await lp.$$eval('[data-t=launch-result]', els => els.map(e => e.textContent));
  check(res.length === 4 && res.every(t => t.startsWith('\u2713')) && (await opened(app)).length >= before + 4, 'offline Spotify: workspace still opens everything, music issue explained');
  check(await lp.$('[data-t=open-in-spotify]') != null, 'offline: offers "Open in Spotify"');
  mock.state.mode = 'ok';

  // disconnect clears the saved tokens
  const sp2 = await panel(app, 'settings', '[data-t=spotify-status]');
  await sp2.click('[data-t=disconnect]');
  await waitFor(() => !fs.existsSync(tokenFile), 3000, 'token removed');
  check(!(await main(app, () => global.__tabby.spotify.connected)), 'Disconnect removes the saved Spotify tokens');
  await app.close();
}

async function focusAndNotes() {
  console.log('\n4. Extras: focus timer, notes search/export, today briefing');
  const app = await launch();
  await menu(app, ['Start']);
  const fp = await panel(app, 'focus', '[data-t=timer]');
  const timerText = await text(fp, '[data-t=timer]');
  check(/^2[45]:\d\d$/.test(timerText), 'focus timer counts down from 25:00 (' + timerText + ')');
  check(await main(app, () => global.__tabby.cat.quiet), 'Tabby goes quiet during focus (no zoomies or cursor hunting)');
  await shot(fp, '12-focus');
  await main(app, (_e, ms) => global.__tabby.setClock(ms), 25 * MIN + 2000);
  await waitFor(async () => (await main(app, () => global.__tabby.assistant.focus && global.__tabby.assistant.focus.phase)) === 'break', 3000, 'break');
  check((await toasts(app)).some(t => t.title.startsWith('Focus session done')) && !(await main(app, () => global.__tabby.cat.quiet)), 'after 25 min: notification, break starts, Tabby stretches');
  await menu(app, ['Break']);
  await main(app, () => global.__tabby.setClock(0));

  await menu(app, ['Notes']);
  const np = await panel(app, 'notes', '[data-t=notes-search]');
  check((await np.$$('[data-t=note]')).length === 1, 'notes list shows the saved note');
  await np.fill('[data-t=notes-search]', 'pointer');
  check((await np.$$('[data-t=note]')).length === 1, 'search finds it');
  await np.fill('[data-t=notes-search]', 'zzzz');
  check((await np.$$('[data-t=note]')).length === 0, 'search filters');
  const md = await main(app, () => global.__tabby.assistant.notesMarkdown(''));
  check(/## \d{2}\/\d{2}\/\d{4}/.test(md) && md.includes('**[C++ Lab]** Ask about pointer arithmetic'), 'Markdown export groups notes by UK date with tags');

  await menu(app, ['Today']);
  const tp = await panel(app, 'today', '#card');
  check((await text(tp, '#card')).includes('Due in the next 7 days'), 'today briefing renders');
  await shot(tp, '13-today');
  await app.close();
}

// ===================================================================================== run
(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  mock = await startMockSpotify();
  const t0 = Date.now();
  try {
    await reminderFlow();
    await deadlinesFlow();
    await workspaceFlow();
    await focusAndNotes();
  } catch (e) {
    failed++;
    console.error('\nERROR:', e.stack || e);
    results.push('ERROR ' + (e.message || e));
  } finally {
    await mock.close();
    const errLog = path.join(DATA, 'error.log');
    if (fs.existsSync(errLog)) { console.log('\napp error.log:\n' + fs.readFileSync(errLog, 'utf8')); }
    fs.writeFileSync(path.join(OUT, 'results.txt'), results.join('\n') + '\n');
    console.log(`\n${passed} passed, ${failed} failed in ${Math.round((Date.now() - t0) / 1000)} s. Data folder: ${DATA}`);
    process.exit(failed ? 1 : 0);
  }
})();
