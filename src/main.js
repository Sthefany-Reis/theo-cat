'use strict';
// Theo - a little cat that lives on your Windows desktop, with Spotify controls and
// "Ask Theo", which hands your questions to Claude or Gemini (your own free or paid account).
//
// Architecture: one transparent, always-on-top, click-through overlay window per monitor, covering
// that monitor's work area (everything except the taskbar). The cat's brain runs
// here in the main process; each overlay just draws the state it is sent. Click-through is switched
// off only while the cursor is over the cat's body, so the rest of the screen stays fully usable.
// The Music card and Ask Theo are ordinary windows opened next to the cat. Theo itself never calls
// an AI service and stores no keys.

const { app, BrowserWindow, screen, Tray, Menu, ipcMain, shell, dialog, clipboard, nativeTheme, session, WebContentsView } = require('electron');
const path = require('path');
const fs = require('fs');
const { findSheets, loadSheet, sheetForRenderer, faceIcon, coatName } = require('./sprites');
const { Cat } = require('./cat');
const { Toy } = require('./toy');
const { createMedia } = require('./media');
const { migrateUserData, COAT_RENAMES } = require('./migrate');
const { ASSISTANTS, assistantId, askLink, remember, isAssistantPage, signInPage } = require('./handoff');

const SIZES = { Small: 0.42, Medium: 0.58, Large: 0.8 };
const TEST = process.env.THEO_TEST === '1';

// Tests use their own data folder, a pretend Spotify and local stand-in pages for claude.ai and Gemini.
if (TEST && process.env.THEO_USER_DATA) app.setPath('userData', process.env.THEO_USER_DATA);
// The app was called "Tabby": bring its settings, coats and Claude sign-in over on the first start.
if (!TEST) migrateUserData(path.join(app.getPath('appData'), 'Tabby'), app.getPath('userData'));
const BASES = {
  claude: (TEST && process.env.THEO_CLAUDE_URL) || ASSISTANTS.claude.newChat,
  gemini: (TEST && process.env.THEO_GEMINI_URL) || ASSISTANTS.gemini.newChat,
};
const TEST_HOSTS = TEST ? Object.values(BASES).filter(b => /^http:\/\/127\.0\.0\.1/.test(b)).map(b => new URL(b).host) : [];
// Each assistant inside Ask Theo keeps its own sign-in here, apart from Theo's other windows.
const PARTITIONS = { claude: 'persist:claude', gemini: 'persist:gemini' };

let settings, settingsPath, userCoatsDir, bundledCoatsDir;
let sheet = null;
let cat = null;
let toy = null;
let tray = null;
let hidden = false;
let media = null;
let chatWin = null, musicWin = null, helpWin = null;
let chatBounds = null;   // where the user left the chat window (this session)
let chatDraft = '';      // unsent question, kept if the window is closed and reopened
let recent = [], recentPath = null; // recent questions, newest first (this computer only)
const overlays = new Map(); // displayId -> { win, area, ready, ignoring, drawing }
const opened = [];          // test mode: links that would have been opened

// On Windows, a full-screen transparent window composited on the GPU costs ~2x the memory and
// more CPU than simply drawing one small sprite in software (measured: ~730 MB/17% vs ~400 MB/10%).
if (process.platform === 'win32') app.disableHardwareAcceleration();

if (!app.requestSingleInstanceLock()) {
  app.quit(); // only one cat at a time
} else {
  app.whenReady().then(start);
  app.on('window-all-closed', () => { /* keep running from the tray */ });
  app.on('will-quit', () => { if (media) media.stop(); });
}

// ---------------------------------------------------------------- error log (userData/error.log)
function logError(where, err) {
  try {
    const file = path.join(app.getPath('userData'), 'error.log');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.appendFileSync(file, `${new Date().toISOString()} [${where}] ${err && err.stack ? err.stack : err}\n`);
  } catch (e) { /* nowhere left to report */ }
}
process.on('uncaughtException', e => logError('main', e));
process.on('unhandledRejection', e => logError('main', e));

// ---------------------------------------------------------------- settings
// Unknown keys (e.g. from older versions, when the app was "Tabby") are kept as they are, so older
// data is never lost.
function loadSettings() {
  // assistant: 'claude' | 'gemini' · askIn: 'theo' | 'browser' · restSide: 'right' | 'left' | 'off' (where he rests when not in use)
  const defaults = { size: 'Medium', coat: '', chase: true, askIn: 'theo', assistant: 'claude', toy: true, restSide: 'right' };
  let s;
  try { s = Object.assign(defaults, JSON.parse(fs.readFileSync(settingsPath, 'utf8'))); }
  catch (e) { s = defaults; }
  if (COAT_RENAMES[s.coat]) s.coat = COAT_RENAMES[s.coat];   // the built-in coats were renamed too
  return s;
}
function saveSettings() {
  try { fs.mkdirSync(path.dirname(settingsPath), { recursive: true }); fs.writeFileSync(settingsPath, JSON.stringify(settings, null, 2)); }
  catch (e) { console.error(e); }
}

// ---------------------------------------------------------------- opening things
function openExternal(url) {
  if (TEST) { opened.push(url); return Promise.resolve(); }
  return shell.openExternal(url);
}

async function openSpotify() {
  try { await openExternal('spotify:'); return { ok: true }; }
  catch (e) {
    try { await openExternal('https://open.spotify.com/'); return { ok: true }; }
    catch (e2) { return { ok: false, message: 'Couldn’t open Spotify.' }; }
  }
}

// ---------------------------------------------------------------- coats (sprite sheets)
// Built-in coats ship in /sprites; anyone can add more by dropping a .json + .png into the
// "coats" folder (menu: Open coats folder). A user coat with the same file name wins.
function coatPaths() {
  const byName = new Map();
  for (const p of findSheets([bundledCoatsDir, userCoatsDir])) byName.set(path.basename(p).toLowerCase(), p);
  return [...byName.values()].sort((a, b) => coatName(a).localeCompare(coatName(b)));
}

function useCoat(p) {
  let next;
  try { next = loadSheet(p); }
  catch (e) { console.error('Could not load coat', p, e); return false; }
  sheet = next;
  settings.coat = path.basename(p);
  if (cat) cat.setSheet(sheet);
  for (const o of overlays.values()) if (o.ready) o.win.webContents.send('sheet', sheetForRenderer(sheet));
  if (tray) tray.setImage(trayIcon());
  return true;
}

// ---------------------------------------------------------------- overlay windows
function createOverlay(display) {
  const area = display.workArea;
  const win = new BrowserWindow({
    x: area.x, y: area.y, width: area.width, height: area.height,
    transparent: true, backgroundColor: '#00000000', frame: false, hasShadow: false,
    resizable: false, movable: false, minimizable: false, maximizable: false, fullscreenable: false,
    skipTaskbar: true, focusable: false, alwaysOnTop: true, show: false,
    acceptFirstMouse: true, roundedCorners: false, enableLargerThanScreen: true,
    title: 'Theo',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true, sandbox: true, nodeIntegration: false,
      backgroundThrottling: false,
    },
  });
  win.setIgnoreMouseEvents(true, { forward: true });
  win.setAlwaysOnTop(true, 'screen-saver');

  const o = { win, area, ready: false, ignoring: true, drawing: false };
  win.webContents.on('console-message', (e) => {
    if (e.level === 'error' || e.level === 'warning') logError('overlay', `${e.message} (${e.sourceId}:${e.lineNumber})`);
  });
  win.webContents.on('render-process-gone', (_e, d) => logError('overlay', 'renderer gone: ' + d.reason));
  win.webContents.on('did-fail-load', (_e, code, desc) => logError('overlay', `load failed ${code} ${desc}`));
  win.webContents.on('did-finish-load', () => {
    o.ready = true;
    win.webContents.send('origin', o.area);
    if (sheet) win.webContents.send('sheet', sheetForRenderer(sheet));
    if (!hidden) win.showInactive();
  });
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  return o;
}

function syncOverlays() {
  const displays = screen.getAllDisplays();
  const ids = new Set(displays.map(d => d.id));
  for (const [id, o] of overlays) if (!ids.has(id)) { o.win.destroy(); overlays.delete(id); }
  for (const d of displays) {
    const o = overlays.get(d.id);
    if (!o) { overlays.set(d.id, createOverlay(d)); continue; }
    const a = d.workArea, b = o.area;
    if (a.x !== b.x || a.y !== b.y || a.width !== b.width || a.height !== b.height) {
      o.area = a;
      o.win.setBounds(a);
      if (o.ready) o.win.webContents.send('origin', a);
    }
  }
  if (cat) { cat.setScreens(displays.map(d => d.workArea)); cat.restArea = screen.getPrimaryDisplay().workArea; }
  if (toy) toy.setScreens(displays.map(d => d.workArea));
}

function setHidden(h) {
  hidden = h;
  for (const o of overlays.values()) { if (h) o.win.hide(); else if (o.ready) o.win.showInactive(); }
  refreshMenu();
}

// ---------------------------------------------------------------- main loop
let lastTick = 0, lastJson = '';
let quitting = false;
app.on('before-quit', () => { quitting = true; });

function tick() {
  if (quitting) return; // windows are being torn down
  const t = performance.now();
  const dt = Math.min(0.05, (t - lastTick) / 1000);
  lastTick = t;
  if (dt > 0) {
    try {
      const cursor = screen.getCursorScreenPoint();
      cat.update(dt, t / 1000, cursor);
      toy.update(dt, cursor);
      if (!hidden) { updateClickThrough(); broadcast(); }
    } catch (e) { logError('tick', e); } // never let one bad frame stop the cat
  }
  // ~40 fps while moving, ~15 fps while resting (the shortest animation frame is 70 ms):
  // smooth when it matters, light on the CPU otherwise.
  setTimeout(tick, hidden ? 100 : cat.isBusy() ? 25 : 66);
}

function updateClickThrough() {
  const r = cat.catRect(), c = cat.cursor;
  const over = cat.mouseDown || toy.held || (c.x >= r.x && c.x < r.x + r.w && c.y >= r.y && c.y < r.y + r.h) ||
    (toy.enabled && toy.contains(c));
  for (const o of overlays.values()) {
    if (o.win.isDestroyed()) continue;
    const ignore = !over;
    if (o.ignoring !== ignore) { o.win.setIgnoreMouseEvents(ignore, { forward: true }); o.ignoring = ignore; }
  }
}

function broadcast() {
  const st = cat.renderState();
  if (!st) return;
  const json = JSON.stringify(st);
  if (json === lastJson) return; // nothing visible changed
  lastJson = json;
  const m = 60;
  let b = st.box;
  if (st.toy) { // the toy can be away from Theo, even on another monitor: draw wherever either is
    const t = toy.rect();
    const x = Math.min(b.x, t.x), y = Math.min(b.y, t.y);
    b = { x, y, w: Math.max(b.x + b.w, t.x + t.w) - x, h: Math.max(b.y + b.h, t.y + t.h) - y };
  }
  for (const o of overlays.values()) {
    if (!o.ready || o.win.isDestroyed()) continue;
    const a = o.area;
    const hit = b.x - m < a.x + a.width && b.x + b.w + m > a.x && b.y - m < a.y + a.height && b.y + b.h + m > a.y;
    if (hit || o.drawing) { o.win.webContents.send('state', hit ? st : null); o.drawing = hit; }
  }
}

// ---------------------------------------------------------------- Music card + Ask Theo windows
// Beside the cat: to his right if there's room, otherwise to his left, resting on the taskbar.
function besideCat(w, h) {
  const display = screen.getDisplayNearestPoint({ x: Math.round(cat.x), y: Math.round(cat.y - 10) });
  const a = display.workArea;
  const box = cat.windowBox();
  let x = box.x + box.w + 6;
  if (x + w > a.x + a.width - 4) x = box.x - w - 6;
  x = Math.max(a.x + 4, Math.min(a.x + a.width - w - 4, x));
  const y = Math.max(a.y + 4, a.y + a.height - h - 6);
  return { x: Math.round(x), y: Math.round(y), width: w, height: Math.min(h, a.height - 8) };
}

const uiPrefs = () => ({
  preload: path.join(__dirname, 'ui', 'preload.js'),
  contextIsolation: true, sandbox: true, nodeIntegration: false,
});

function guard(win, name) {
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', e => e.preventDefault());
  win.webContents.on('console-message', e => {
    if (e.level === 'error') logError(name, `${e.message} (${e.sourceId}:${e.lineNumber})`);
  });
}

function openChat() {
  if (chatWin && !chatWin.isDestroyed()) { chatWin.show(); chatWin.focus(); return chatWin; }
  const bounds = chatBounds || besideCat(420, 650);
  chatWin = new BrowserWindow(Object.assign({}, bounds, {
    minWidth: 320, minHeight: 340, frame: false, resizable: true, show: false,
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#111827' : '#f7f9fc', // matches the chat's blue theme
    title: 'Ask Theo', fullscreenable: false,
    webPreferences: uiPrefs(),
  }));
  guard(chatWin, 'chat');
  chatWin.once('ready-to-show', () => { chatWin.show(); chatWin.focus(); });
  chatWin.on('close', () => { chatBounds = chatWin.getBounds(); });
  chatWin.on('resize', layoutSite);
  chatWin.on('closed', () => { closeSiteView(); chatWin = null; });
  chatWin.loadFile(path.join(__dirname, 'ui', 'chat.html'));
  return chatWin;
}

// The assistant inside the Ask Theo window: the real site (claude.ai or gemini.google.com) shown
// under Ask Theo's bar, with the user's own account. It gets no access to Theo (no preload,
// sandboxed), each assistant keeps its own sign-in, and only that assistant's pages (plus Apple and
// Microsoft sign-in for Claude) load in it; any other link opens in the normal browser.
let siteView = null;     // the assistant's page inside the Ask Theo window
let siteId = null;       // which assistant it is: 'claude' | 'gemini'
let siteTop = 56;        // height of Ask Theo's bar above it (the page reports it)
const hintsShown = [];   // test mode: the tips Ask Theo's bar showed

function layoutSite() {
  if (!siteView || !chatWin || chatWin.isDestroyed()) return;
  const [w, h] = chatWin.getContentSize();
  siteView.setBounds({ x: 0, y: siteTop, width: w, height: Math.max(0, h - siteTop) });
}

function createSiteView(id) {
  const ses = session.fromPartition(PARTITIONS[id]);
  // Copy buttons on the site may write to the clipboard; nothing else (camera, mic, location…).
  ses.setPermissionRequestHandler((_wc, perm, cb) => cb(perm === 'clipboard-sanitized-write'));
  ses.setPermissionCheckHandler((_wc, perm) => perm === 'clipboard-sanitized-write');
  const view = new WebContentsView({
    webPreferences: { partition: PARTITIONS[id], contextIsolation: true, sandbox: true, nodeIntegration: false, spellcheck: true },
  });
  view.setBackgroundColor(nativeTheme.shouldUseDarkColors ? '#262624' : '#faf9f5');
  const wc = view.webContents;
  const elsewhere = target => { if (/^https?:\/\//i.test(target)) openExternal(target).catch(e => logError('link', e)); };
  // site: stays here · apple/microsoft: their sign-in (Claude), allowed here · google: tip · other: the browser
  const kind = target => isAssistantPage(id, target, TEST_HOSTS) ? 'site' : (signInPage(target) || 'other');
  const allowedHere = k => k === 'site' || (id === 'claude' && (k === 'apple' || k === 'microsoft'));
  wc.setWindowOpenHandler(({ url: target }) => {
    const k = kind(target);
    if (k !== 'site' && allowedHere(k)) return { action: 'allow', overrideBrowserWindowOptions: { autoHideMenuBar: true, parent: chatWin } };
    if (k === 'site') wc.loadURL(target).catch(e => logError(id, e));
    else if (k === 'google') googleBlocked(id, wc);
    else elsewhere(target);
    return { action: 'deny' };
  });
  // A sign-in pop-up may only show its own and the assistant's pages.
  wc.on('did-create-window', child => {
    const keep = (e, target) => { if (e.isMainFrame !== false && !allowedHere(kind(target))) { e.preventDefault(); elsewhere(target); } };
    child.webContents.on('will-navigate', keep);
    child.webContents.on('will-redirect', keep);
    child.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  });
  // Only the page itself is checked: frames inside it (e.g. the website's bot check) may load
  // from other addresses as the site needs.
  const stayOnSite = (e, target) => {
    if (e.isMainFrame === false) return;
    const k = kind(target);
    if (allowedHere(k)) return;
    e.preventDefault();
    if (k === 'google') googleBlocked(id, wc); else elsewhere(target);
  };
  wc.on('will-navigate', stayOnSite);
  wc.on('will-redirect', stayOnSite);
  return view;
}

function hint(text) {
  if (TEST) hintsShown.push(text);
  toChat('chat:hint', text);
}

// Google doesn't allow its sign-in inside apps. Instead of an error: for Claude, stay on the
// sign-in page with the cursor in the email box; for Gemini (Google accounts only), keep using it
// without signing in, or open it in the browser to use the Google account.
function googleBlocked(id, wc) {
  if (id === 'gemini') {
    hint('Google sign-in doesn’t work inside apps. You can keep using Gemini here without signing in, or click “Open in browser” to use your Google account.');
    return;
  }
  hint('Google sign-in doesn’t work inside apps, so sign in with your email instead: type it in the email box below and follow the steps Claude sends you.');
  wc.executeJavaScript(`(() => {
    const e = document.querySelector('input[type=email], input[name=email], input[autocomplete=email], #email');
    if (e) { e.scrollIntoView({ block: 'center' }); e.focus(); }
  })()`).catch(() => {});
}

// Gemini doesn't read the question from the link, so once its page is ready, put the cursor in its
// question box and paste the question (which Theo has just copied). It isn't sent: you press Enter.
function pasteQuestion(wc, tries = 24) {
  if (wc.isDestroyed()) return;
  wc.executeJavaScript(`(() => {
    const box = document.querySelector('rich-textarea [contenteditable=true], div.ql-editor[contenteditable=true], [contenteditable=true][role=textbox], [contenteditable=true], textarea');
    if (!box) return false;
    box.focus();
    return true;
  })()`).then(found => {
    if (found) {
      wc.focus();
      wc.paste();
      hint('Your question is in Gemini’s box: press Enter to send it.');
    } else if (tries > 0) setTimeout(() => pasteQuestion(wc, tries - 1), 500);
    else hint('Click Gemini’s question box and press Ctrl+V to paste your question.');
  }).catch(() => { if (tries > 0) setTimeout(() => pasteQuestion(wc, tries - 1), 500); });
}

function toChat(channel, payload) {
  if (chatWin && !chatWin.isDestroyed()) chatWin.webContents.send(channel, payload);
}

// Show the assistant (at url) under Ask Theo's bar, making the window big enough to read answers.
function showSite(id, url) {
  const win = openChat();
  if (siteView && siteId !== id) closeSiteView();   // switching assistant: its own page and sign-in
  if (!siteView) { siteView = createSiteView(id); siteId = id; }
  if (!win.contentView.children.includes(siteView)) win.contentView.addChildView(siteView);
  const b = win.getBounds(), a = screen.getDisplayMatching(b).workArea;
  if (b.width < 760 || b.height < 640) {
    const w = Math.min(900, a.width - 16), h = Math.min(800, a.height - 16);
    win.setBounds({ x: Math.max(a.x + 8, Math.min(b.x, a.x + a.width - w - 8)), y: Math.max(a.y + 8, Math.min(b.y, a.y + a.height - h - 8)), width: w, height: h });
  }
  layoutSite();
  const wc = siteView.webContents;
  toChat('chat:mode', 'site');
  if (!ASSISTANTS[id].prefill) wc.once('did-finish-load', () => setTimeout(() => pasteQuestion(wc), 300));
  wc.loadURL(url).catch(e => logError(id, e));
}

function hideSite() {
  if (siteView && chatWin && !chatWin.isDestroyed() && chatWin.contentView.children.includes(siteView)) chatWin.contentView.removeChildView(siteView);
}

function closeSiteView() {
  if (!siteView) return;
  hideSite();
  try { siteView.webContents.close(); } catch (e) { /* already gone */ }
  siteView = null; siteId = null;
}

function saveRecent() {
  try { fs.writeFileSync(recentPath, JSON.stringify(recent, null, 1)); } catch (e) { logError('recent', e); }
}

// "How to use Theo": opens by itself the first time Theo starts (after installing), and from the menu.
function openHelp() {
  if (helpWin && !helpWin.isDestroyed()) { helpWin.show(); helpWin.focus(); return helpWin; }
  const a = screen.getPrimaryDisplay().workArea, w = 500, h = Math.min(720, a.height - 40);
  helpWin = new BrowserWindow({
    x: Math.round(a.x + (a.width - w) / 2), y: Math.round(a.y + (a.height - h) / 2), width: w, height: h,
    minWidth: 360, minHeight: 360, frame: false, resizable: true, show: false, title: 'How to use Theo',
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#2a231e' : '#fffaf4', fullscreenable: false,
    webPreferences: uiPrefs(),
  });
  guard(helpWin, 'help');
  helpWin.once('ready-to-show', () => { helpWin.show(); helpWin.focus(); });
  helpWin.on('closed', () => { helpWin = null; });
  helpWin.loadFile(path.join(__dirname, 'ui', 'welcome.html'));
  return helpWin;
}

function openMusic() {
  if (musicWin && !musicWin.isDestroyed()) { musicWin.show(); musicWin.focus(); return musicWin; }
  musicWin = new BrowserWindow(Object.assign({}, besideCat(376, 232), {
    frame: false, transparent: true, backgroundColor: '#00000000', hasShadow: false, resizable: false,
    maximizable: false, minimizable: false, fullscreenable: false, skipTaskbar: true, alwaysOnTop: true,
    show: false, title: 'Music',
    webPreferences: uiPrefs(),
  }));
  musicWin.setAlwaysOnTop(true, 'screen-saver');
  guard(musicWin, 'music');
  musicWin.once('ready-to-show', () => { musicWin.show(); musicWin.moveTop(); });
  musicWin.on('closed', () => { musicWin = null; });
  musicWin.loadFile(path.join(__dirname, 'ui', 'music.html'));
  return musicWin;
}

const handlers = {
  // ---- Ask Theo
  'chat:init': () => ({ draft: chatDraft, recent, askIn: settings.askIn, assistant: settings.assistant, mode: siteView && chatWin && chatWin.contentView.children.includes(siteView) ? 'site' : 'ask' }),
  // the height of Ask Theo's bar, so the assistant's page sits right under it
  'chat:layout': top => { siteTop = Math.max(0, Math.min(400, Math.round(Number(top) || 0))); layoutSite(); return true; },
  'chat:new-question': () => { hideSite(); return true; },
  'chat:site-in-browser': async () => {
    const id = siteId || settings.assistant, url = siteView ? siteView.webContents.getURL() : '';
    await openExternal(isAssistantPage(id, url, TEST_HOSTS) ? url : BASES[id]).catch(e => logError('link', e));
    return true;
  },
  'chat:draft': text => { chatDraft = String(text || '').slice(0, 100000); return true; },
  // Opens the question in Claude or Gemini (right in the Ask Theo window, or the browser) and
  // copies it, so it can be pasted if it isn't filled in.
  'chat:ask': async text => {
    const id = assistantId(settings.assistant), A = ASSISTANTS[id];
    const r = askLink(text, BASES[id]);
    if (!r.ok) return r;
    cat.noteUse();
    clipboard.writeText(r.text);
    recent = remember(recent, r.text);
    saveRecent();
    const where = settings.askIn === 'browser' ? 'browser' : 'theo';
    if (where === 'theo') showSite(id, r.url);
    else {
      try { await openExternal(r.url); }
      catch (e) { logError('ask', e); return { ok: false, recent, message: `Couldn’t open your browser. Your question is copied: open ${A.name} and press Ctrl+V.` }; }
    }
    chatDraft = '';
    cat.setThinking(true);                      // a little "thinking it over" moment as he hands it off
    setTimeout(() => cat.setThinking(false), 3000);
    return { ok: true, prefilled: A.prefill && r.prefilled, where, assistant: A.name, recent };
  },
  'chat:assistant': id => { settings.assistant = assistantId(id); saveSettings(); return settings.assistant; },
  'chat:where': where => { settings.askIn = where === 'browser' ? 'browser' : 'theo'; saveSettings(); return settings.askIn; },
  'chat:clear-recent': () => { recent = []; try { fs.rmSync(recentPath, { force: true }); } catch (e) { logError('recent', e); } return recent; },
  // signs out of Claude and Gemini in Ask Theo (deletes their cookies and site data)
  'ai:sign-out': async () => {
    closeSiteView();
    for (const p of Object.values(PARTITIONS)) await session.fromPartition(p).clearStorageData();
    return true;
  },
  // ---- Music (the Spotify app on this computer)
  'media:state': () => media.state(),
  'media:control': action => { cat.noteUse(); return media.control(action); },
  'media:open': () => openSpotify(),
  // ---- shared
  // ---- How to use Theo
  'help:done': () => {
    settings.welcomeShown = true; saveSettings();
    if (helpWin && !helpWin.isDestroyed()) helpWin.close();
    return true;
  },
  'help:ask': () => { openChat(); return true; },
  'window:close': (_p, wc) => { const w = BrowserWindow.fromWebContents(wc); if (w) w.close(); return true; },
};

// The right-click menu on Theo. Windows only closes a menu when you click elsewhere if the window
// that opened it is in front, and Theo's overlay normally never takes focus. So the overlay may take
// focus just while the menu is open, then goes back to never taking it.
let catMenu = null;
const rectHas = (r, p) => p.x >= r.x && p.x < r.x + r.w && p.y >= r.y && p.y < r.y + r.h;
function showCatMenu(win) {
  if (!win || win.isDestroyed()) return;
  cat.noteUse();
  catMenu = buildMenu();
  win.setFocusable(true);
  win.focus();
  catMenu.popup({
    window: win,
    callback: () => { catMenu = null; if (!win.isDestroyed()) { win.setFocusable(false); win.blur(); } },
  });
}

function setupIpc() {
  ipcMain.on('mouse', (e, type) => {
    if (type === 'down') {
      const c = screen.getCursorScreenPoint();
      if (toy.enabled && toy.contains(c) && !rectHas(cat.catRect(), c)) { toy.grab(c); cat.noteUse(); }
      else cat.onMouseDown();
    } else if (type === 'up') {
      if (toy.held) toy.release(screen.getCursorScreenPoint(), cat.cursorVx, cat.cursorVy);
      else cat.onMouseUp();
    }
    else if (type === 'menu') showCatMenu(BrowserWindow.fromWebContents(e.sender));
  });
  ipcMain.handle('theo', async (e, channel, payload) => {
    const fn = handlers[channel];
    if (!fn) throw new Error('Unknown request ' + channel);
    return fn(payload, e.sender);
  });
}

// ---------------------------------------------------------------- tray + menu
function trayIcon() {
  return faceIcon(sheet, 32);
}

function buildMenu() {
  const coats = coatPaths();
  const current = coats.findIndex(p => path.basename(p) === settings.coat);
  const next = coats.length > 1 ? coats[(current + 1) % coats.length] : null;
  const login = app.getLoginItemSettings();

  const template = [
    { label: 'Theo \u{1F43E}', enabled: false },
    { type: 'separator' },
    { label: '\u{1F4AC} Ask Theo…', click: () => openChat() },
    { label: '\u{1F3B5} Music…', click: () => openMusic() },
    { label: '❓ How to use Theo…', click: () => openHelp() },
    { type: 'separator' },
  ];
  if (next) template.push({ label: '\u{1F431} Switch to ' + coatName(next), click: () => { useCoat(next); saveSettings(); refreshMenu(); } });
  template.push(
    { label: 'Call Theo here', click: () => cat.callHere(screen.getCursorScreenPoint()) },
    { label: "Let's play!", click: () => cat.play() },
    { label: 'Time for a nap', click: () => cat.nap() },
    { type: 'separator' },
    { label: 'Chase my cursor', type: 'checkbox', checked: settings.chase,
      click: (item) => { settings.chase = item.checked; cat.chaseEnabled = item.checked; if (!item.checked) cat.chaseUntil = 0; saveSettings(); } },
    { label: 'Coat', submenu: [
      ...coats.map(p => ({ label: coatName(p), type: 'radio', checked: path.basename(p) === settings.coat,
        click: () => { useCoat(p); saveSettings(); refreshMenu(); } })),
      { type: 'separator' },
      { label: 'Open coats folder…', click: () => { fs.mkdirSync(userCoatsDir, { recursive: true }); shell.openPath(userCoatsDir); } },
    ] },
    { label: 'Size', submenu: Object.keys(SIZES).map(n => ({ label: n, type: 'radio', checked: settings.size === n,
      click: () => { settings.size = n; cat.setScale(SIZES[n]); toy.setScale(SIZES[n]); saveSettings(); } })) },
    { label: '🧶 Toy', type: 'checkbox', checked: settings.toy,
      click: (item) => { settings.toy = item.checked; setToy(item.checked); saveSettings(); } },
    { label: 'Resting spot', submenu: [['right', 'Right side'], ['left', 'Left side'], ['off', 'Anywhere (no resting spot)']]
      .map(([v, l]) => ({ label: l, type: 'radio', checked: settings.restSide === v,
        click: () => { settings.restSide = v; cat.restSide = v; saveSettings(); } })) },
  );
  template.push(
    { label: 'Hide Theo', type: 'checkbox', checked: hidden, click: (item) => setHidden(item.checked) },
    { label: 'Start with Windows', type: 'checkbox', checked: login.openAtLogin,
      click: (item) => app.setLoginItemSettings({
        openAtLogin: item.checked,
        // the Windows "portable" build runs from a temp folder; point at the real .exe instead
        path: process.env.PORTABLE_EXECUTABLE_FILE || process.execPath,
      }) },
    { type: 'separator' },
    { label: 'Say goodbye (quit)', click: () => app.quit() },
  );
  return Menu.buildFromTemplate(template);
}

// The toy appears next to Theo when switched on, and disappears when switched off.
function setToy(on) {
  toy.enabled = on;
  if (on) toy.place(cat.x + (cat.x > (cat.minX + cat.maxX) / 2 ? -1 : 1) * 140 * cat.scale);
  else if (cat.state === 'ToyChase') cat.goTo('Idle', 2);
}

function refreshMenu() { if (tray) tray.setContextMenu(buildMenu()); }

// Test helper: click a menu item by its label path (prefix match), e.g. ['Size', 'Large'].
function clickMenu(labels) {
  let items = buildMenu().items;
  let item = null;
  for (const label of labels) {
    item = items.find(i => i.label === label || i.label.startsWith(label) || i.label.includes(label));
    if (!item) throw new Error('No menu item ' + label);
    items = item.submenu ? item.submenu.items : [];
  }
  cat.noteUse();
  item.click(); // MenuItem.click flips checkboxes/radios first, exactly like a real click
  return item.label;
}

// ---------------------------------------------------------------- startup
async function start() {
  settingsPath = path.join(app.getPath('userData'), 'settings.json');
  userCoatsDir = path.join(app.getPath('userData'), 'coats');
  bundledCoatsDir = path.join(__dirname, '..', 'sprites');
  settings = loadSettings();

  const coats = coatPaths();
  const preferred = coats.find(p => path.basename(p) === settings.coat);
  if (!coats.length || !(preferred && useCoat(preferred)) && !coats.some(p => useCoat(p))) {
    dialog.showErrorBox('Theo', 'No sprite sheets found. Put a .json + .png pair in:\n' + userCoatsDir);
    app.quit();
    return;
  }
  saveSettings();

  cat = new Cat();
  cat.chaseEnabled = settings.chase;
  cat.setSheet(sheet);
  cat.setScale(SIZES[settings.size] || SIZES.Medium);
  cat.restSide = ['left', 'right', 'off'].includes(settings.restSide) ? settings.restSide : 'right';
  toy = new Toy();
  toy.setScale(SIZES[settings.size] || SIZES.Medium);
  cat.toy = toy;
  syncOverlays();
  cat.arrive(screen.getPrimaryDisplay().workArea);
  cat.noteUse(performance.now() / 1000);
  setToy(settings.toy !== false);
  // the first start (right after installing): show how to use Theo, once he has landed
  if (!settings.welcomeShown) setTimeout(() => { if (!quitting) openHelp(); }, TEST ? 0 : 1800);

  for (const ev of ['display-added', 'display-removed', 'display-metrics-changed']) screen.on(ev, syncOverlays);

  // Spotify (no login)
  media = createMedia({ dir: path.join(app.getPath('userData'), 'bridge'), log: logError, fake: TEST && process.env.THEO_MEDIA_MOCK === '1' });
  // Theo 2.0 could store an encrypted API key, and 2.3 could keep a ChatGPT sign-in; Ask Theo
  // uses neither any more, so don't keep them.
  try { fs.rmSync(path.join(app.getPath('userData'), 'ai-key.bin'), { force: true }); } catch (e) { logError('old key', e); }
  try { fs.rmSync(path.join(app.getPath('userData'), 'Partitions', 'chatgpt'), { recursive: true, force: true }); } catch (e) { logError('old chatgpt', e); }
  settings.assistant = assistantId(settings.assistant);   // 2.3's "chatgpt" becomes Claude
  recentPath = path.join(app.getPath('userData'), 'ask-recent.json');
  try { recent = JSON.parse(fs.readFileSync(recentPath, 'utf8')).reduceRight((l, q) => typeof q === 'string' ? remember(l, q) : l, []); } catch (e) { recent = []; }
  setupIpc();

  tray = new Tray(trayIcon());
  tray.setToolTip('Theo the cat');
  refreshMenu();
  tray.on('double-click', () => cat.callHere(screen.getCursorScreenPoint()));
  tray.on('right-click', () => cat.noteUse());

  lastTick = performance.now();
  tick();

  if (TEST) {
    global.__theo = {
      cat, media, opened, clickMenu, handlers,
      menuLabels: () => buildMenu().items.map(i => i.label), // separators appear as ''
      settings: () => settings, hidden: () => hidden,
      chatWin: () => chatWin, musicWin: () => musicWin, helpWin: () => helpWin, siteView: () => siteView, siteId: () => siteId, siteShowing: () => !!(siteView && chatWin && !chatWin.isDestroyed() && chatWin.contentView.children.includes(siteView)),
      recent: () => recent, hintsShown,
      overlaysVisible: () => [...overlays.values()].some(o => !o.win.isDestroyed() && o.win.isVisible()),
      toy, catMenuOpen: () => !!catMenu, closeCatMenu: () => { if (catMenu) catMenu.closePopup(); },
      overlaysFocusable: () => [...overlays.values()].some(o => !o.win.isDestroyed() && o.win.isFocusable()),
    };
  }
}
