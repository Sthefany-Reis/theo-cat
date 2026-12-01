'use strict';
// Theo - a little cat that lives on your desktop (Windows + macOS), with Spotify controls and
// "Ask Theo", a general-purpose AI assistant (Claude, using your own API key).
//
// Architecture: one transparent, always-on-top, click-through overlay window per monitor, covering
// that monitor's work area (everything except the taskbar / Dock / menu bar). The cat's brain runs
// here in the main process; each overlay just draws the state it is sent. Click-through is switched
// off only while the cursor is over the cat's body, so the rest of the screen stays fully usable.
// The Music card and the Ask Theo chat are ordinary windows opened next to the cat; all AI calls
// and the API key stay in this process.

const { app, BrowserWindow, screen, Tray, Menu, ipcMain, shell, dialog, clipboard, nativeTheme } = require('electron');
const path = require('path');
const fs = require('fs');
const { findSheets, loadSheet, sheetForRenderer, faceIcon, coatName } = require('./sprites');
const { Cat } = require('./cat');
const { createMedia } = require('./media');
const { KeyStore } = require('./keystore');
const { AskTheo } = require('./ai');
const { prepareFile } = require('./attachments');

const isMac = process.platform === 'darwin';
const SIZES = { Small: 0.42, Medium: 0.58, Large: 0.8 };
const TEST = process.env.TABBY_TEST === '1';

// Tests use their own data folder, a pretend Spotify and a local stand-in for the AI provider.
if (TEST && process.env.TABBY_USER_DATA) app.setPath('userData', process.env.TABBY_USER_DATA);

let settings, settingsPath, userCoatsDir, bundledCoatsDir;
let sheet = null;
let cat = null;
let tray = null;
let hidden = false;
let media = null, keys = null, ai = null;
let chatWin = null, musicWin = null;
let chatBounds = null;   // where the user left the chat window (this session)
let chatDraft = '';      // unsent text, kept if the chat window is closed and reopened
const overlays = new Map(); // displayId -> { win, area, ready, ignoring, drawing }
const opened = [];          // test mode: links that would have been opened
const testPaths = {};       // test mode: files a dialog would have returned

// On Windows, a full-screen transparent window composited on the GPU costs ~2x the memory and
// more CPU than simply drawing one small sprite in software (measured: ~730 MB/17% vs ~400 MB/10%).
if (process.platform === 'win32') app.disableHardwareAcceleration();

if (!app.requestSingleInstanceLock()) {
  app.quit(); // only one cat at a time
} else {
  if (isMac && app.dock) app.dock.hide(); // no Dock icon: Theo lives in the menu bar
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
// Unknown keys (e.g. from Tabby 1.1) are kept as they are, so older data is never lost.
function loadSettings() {
  const defaults = { size: 'Medium', coat: '', chase: true, overFullscreen: false };
  try { return Object.assign(defaults, JSON.parse(fs.readFileSync(settingsPath, 'utf8'))); }
  catch (e) { return defaults; }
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
  win.setAlwaysOnTop(true, isMac ? 'floating' : 'screen-saver');
  if (isMac) win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: settings.overFullscreen, skipTransformProcessType: true });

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
  if (cat) cat.setScreens(displays.map(d => d.workArea));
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
      cat.update(dt, t / 1000, screen.getCursorScreenPoint());
      if (!hidden) { updateClickThrough(); broadcast(); }
    } catch (e) { logError('tick', e); } // never let one bad frame stop the cat
  }
  // ~40 fps while moving, ~15 fps while resting (the shortest animation frame is 70 ms):
  // smooth when it matters, light on the CPU otherwise.
  setTimeout(tick, hidden ? 100 : cat.isBusy() ? 25 : 66);
}

function updateClickThrough() {
  const r = cat.catRect(), c = cat.cursor;
  const over = cat.mouseDown || (c.x >= r.x && c.x < r.x + r.w && c.y >= r.y && c.y < r.y + r.h);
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
  const m = 60, b = st.box;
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
  const bounds = chatBounds || besideCat(440, 600);
  chatWin = new BrowserWindow(Object.assign({}, bounds, {
    minWidth: 340, minHeight: 380, frame: false, resizable: true, show: false,
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#2a231e' : '#fffaf4',
    title: 'Ask Theo', fullscreenable: false,
    webPreferences: uiPrefs(),
  }));
  guard(chatWin, 'chat');
  chatWin.once('ready-to-show', () => { chatWin.show(); chatWin.focus(); });
  chatWin.on('close', () => { chatBounds = chatWin.getBounds(); });
  chatWin.on('closed', () => { chatWin = null; });
  chatWin.loadFile(path.join(__dirname, 'ui', 'chat.html'));
  return chatWin;
}

function openMusic() {
  if (musicWin && !musicWin.isDestroyed()) { musicWin.show(); musicWin.focus(); return musicWin; }
  musicWin = new BrowserWindow(Object.assign({}, besideCat(376, 232), {
    frame: false, transparent: true, backgroundColor: '#00000000', hasShadow: false, resizable: false,
    maximizable: false, minimizable: false, fullscreenable: false, skipTaskbar: true, alwaysOnTop: true,
    show: false, title: 'Music',
    webPreferences: uiPrefs(),
  }));
  musicWin.setAlwaysOnTop(true, isMac ? 'pop-up-menu' : 'screen-saver');
  guard(musicWin, 'music');
  musicWin.once('ready-to-show', () => { musicWin.show(); musicWin.moveTop(); });
  musicWin.on('closed', () => { musicWin = null; });
  musicWin.loadFile(path.join(__dirname, 'ui', 'music.html'));
  return musicWin;
}

function toChat(channel, payload) {
  if (chatWin && !chatWin.isDestroyed()) chatWin.webContents.send(channel, payload);
}

const ATTACH_FILTERS = [
  { name: 'Documents and code', extensions: ['pdf', 'docx', 'txt', 'md', 'csv', 'tsv', 'js', 'ts', 'jsx', 'tsx', 'py', 'java', 'c', 'h', 'cpp', 'hpp', 'cs', 'go', 'rs', 'rb', 'php', 'swift', 'kt', 'sql', 'sh', 'ps1', 'html', 'css', 'json', 'xml', 'yaml', 'yml'] },
  { name: 'All files', extensions: ['*'] },
];

const handlers = {
  // ---- Ask Theo
  'chat:init': () => ({ hasKey: keys.hasKey, messages: ai.view(), busy: ai.busy, draft: chatDraft, pending: [...ai.pending.values()].map(a => ({ id: a.id, name: a.name, kind: a.kind, notes: a.notes, error: a.error })) }),
  'chat:send': p => ai.send(p || {}),
  'chat:stop': () => ai.stop(),
  'chat:new': () => { ai.newChat(); return true; },
  'chat:draft': text => { chatDraft = String(text || '').slice(0, 100000); return true; },
  'chat:pick': async (_p, wc) => {
    let files;
    if (TEST) files = testPaths.pick || [];
    else {
      const r = await dialog.showOpenDialog(BrowserWindow.fromWebContents(wc), { title: 'Attach files for Theo', properties: ['openFile', 'multiSelections'], filters: ATTACH_FILTERS });
      if (r.canceled) return [];
      files = r.filePaths;
    }
    return ai.addAttachments(files.map(prepareFile));
  },
  // files dropped onto the chat window (the page sends the paths of exactly what was dropped)
  'chat:attach': p => ai.addAttachments(((p && p.paths) || []).slice(0, 20).map(prepareFile)),
  'chat:remove': id => { ai.removeAttachment(id); return true; },
  'ai:set-key': async key => {
    const k = String(key || '').trim();
    if (!k) return { ok: false, message: 'Paste your API key first.' };
    const v = await ai.validateKey(k);
    if (!v.ok) return v;
    await keys.save(k);
    return { ok: true };
  },
  'ai:clear-key': () => { keys.clear(); return true; },
  // ---- Music (the Spotify app on this computer)
  'media:state': () => media.state(),
  'media:control': action => media.control(action),
  'media:open': () => openSpotify(),
  // ---- shared
  'clipboard:write': async text => { await clipboard.writeText(String(text || '')); return true; },
  'open-link': url => {
    if (!/^https?:\/\//i.test(String(url || ''))) return { ok: false };
    return openExternal(String(url)).then(() => ({ ok: true }));
  },
  'window:close': (_p, wc) => { const w = BrowserWindow.fromWebContents(wc); if (w) w.close(); return true; },
};

function setupIpc() {
  ipcMain.on('mouse', (e, type) => {
    if (type === 'down') cat.onMouseDown();
    else if (type === 'up') cat.onMouseUp();
    else if (type === 'menu') buildMenu().popup({ window: BrowserWindow.fromWebContents(e.sender) });
  });
  ipcMain.handle('theo', async (e, channel, payload) => {
    const fn = handlers[channel];
    if (!fn) throw new Error('Unknown request ' + channel);
    return fn(payload, e.sender);
  });
}

// ---------------------------------------------------------------- tray + menu
function trayIcon() {
  return faceIcon(sheet, isMac ? 18 : 32);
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
      click: () => { settings.size = n; cat.setScale(SIZES[n]); saveSettings(); } })) },
  );
  if (isMac) template.push({ label: 'Show over fullscreen apps', type: 'checkbox', checked: settings.overFullscreen,
    click: (item) => {
      settings.overFullscreen = item.checked; saveSettings();
      for (const o of overlays.values()) o.win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: item.checked, skipTransformProcessType: true });
    } });
  template.push(
    { label: 'Hide Theo', type: 'checkbox', checked: hidden, click: (item) => setHidden(item.checked) },
    { label: isMac ? 'Open at login' : 'Start with Windows', type: 'checkbox', checked: login.openAtLogin,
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
  syncOverlays();
  cat.arrive(screen.getPrimaryDisplay().workArea);

  for (const ev of ['display-added', 'display-removed', 'display-metrics-changed']) screen.on(ev, syncOverlays);

  // Spotify (no login) and Ask Theo
  media = createMedia({ dir: path.join(app.getPath('userData'), 'bridge'), log: logError, fake: TEST && process.env.TABBY_MEDIA_MOCK === '1' });
  keys = new KeyStore(path.join(app.getPath('userData'), 'ai-key.bin'));
  await keys.load();
  ai = new AskTheo({
    keys, log: logError,
    baseURL: TEST ? process.env.TABBY_AI_BASE_URL : undefined,
    emit: (ev, p) => {
      if (ev === 'busy') { cat.setThinking(!!p); toChat('chat:busy', !!p); }
      else if (ev === 'update') toChat('chat:update', ai.view());
      else if (ev === 'delta') toChat('chat:delta', p);
    },
  });
  setupIpc();

  tray = new Tray(trayIcon());
  tray.setToolTip('Theo the cat');
  refreshMenu();
  tray.on('double-click', () => cat.callHere(screen.getCursorScreenPoint()));

  lastTick = performance.now();
  tick();

  if (TEST) {
    global.__theo = {
      cat, ai, keys, media, opened, testPaths, clickMenu, handlers,
      menuLabels: () => buildMenu().items.map(i => i.label), // separators appear as ''
      settings: () => settings, hidden: () => hidden,
      chatWin: () => chatWin, musicWin: () => musicWin,
      overlaysVisible: () => [...overlays.values()].some(o => !o.win.isDestroyed() && o.win.isVisible()),
    };
  }
}
