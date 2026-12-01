'use strict';
// Tabby - a little cat that lives on your desktop (Windows + macOS), now also a study & placement
// assistant: linked reminders, deadlines, one-click workspaces, quick notes, focus timer, Spotify.
//
// Architecture: one transparent, always-on-top, click-through overlay window per monitor, covering
// that monitor's work area (everything except the taskbar / Dock / menu bar). The cat's brain runs
// here in the main process; each overlay just draws the state it is sent. Click-through is switched
// off only while the cursor is over the cat's body, so the rest of the screen stays fully usable.
// Assistant features open as small panels next to the cat (see panels.js).

const { app, BrowserWindow, screen, Tray, Menu, ipcMain, shell, globalShortcut, dialog, clipboard } = require('electron');
const path = require('path');
const fs = require('fs');
const { findSheets, loadSheet, sheetForRenderer, faceIcon, coatName } = require('./sprites');
const { Cat } = require('./cat');
const T = require('./shared/time');
const { Store } = require('./store');
const { Assistant } = require('./assistant');
const { Panels } = require('./panels');
const { Notifier } = require('./notify');
const { Spotify, parseSpotifyLink, REDIRECT_URI } = require('./spotify');
const { createMedia, shareText } = require('./media');

const isMac = process.platform === 'darwin';
const SIZES = { Small: 0.42, Medium: 0.58, Large: 0.8 };
const TEST = process.env.TABBY_TEST === '1';
const DEFAULT_HOTKEY = 'CommandOrControl+Alt+N';

// Tests run against their own data folder so they never touch real reminders/notes,
// and may start with the clock moved forward (to simulate time passing while the app was closed).
if (TEST && process.env.TABBY_USER_DATA) app.setPath('userData', process.env.TABBY_USER_DATA);
if (TEST && process.env.TABBY_CLOCK_OFFSET) T.setOffset(Number(process.env.TABBY_CLOCK_OFFSET));

let settings, settingsPath, userCoatsDir, bundledCoatsDir;
let sheet = null;
let cat = null;
let tray = null;
let hidden = false;
let store, assistant, panels, notifier, spotify, media;
let hotkeyOk = true;
const overlays = new Map(); // displayId -> { win, area, ready, ignoring, drawing }
const opened = [];          // test mode: things that would have been opened

// On Windows, a full-screen transparent window composited on the GPU costs ~2x the memory and
// more CPU than simply drawing one small sprite in software (measured: ~730 MB/17% vs ~400 MB/10%).
if (process.platform === 'win32') app.disableHardwareAcceleration();

// Windows needs an AppUserModelID for notifications (the installer's shortcut carries the same id).
if (process.platform === 'win32') app.setAppUserModelId(app.isPackaged ? 'app.tabbypet.desktop' : process.execPath);

if (!app.requestSingleInstanceLock()) {
  app.quit(); // only one cat at a time
} else {
  if (isMac && app.dock) app.dock.hide(); // no Dock icon: Tabby lives in the menu bar
  app.whenReady().then(start);
  app.on('window-all-closed', () => { /* keep running from the tray */ });
  app.on('will-quit', () => { globalShortcut.unregisterAll(); if (store) store.saveNow(); if (media) media.stop(); });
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
function loadSettings() {
  const defaults = {
    size: 'Medium', coat: '', chase: true, overFullscreen: false,
    noteHotkey: DEFAULT_HOTKEY, spotifyClientId: '', focusMinutes: 25, breakMinutes: 5, briefingAtStart: true,
  };
  try { return Object.assign(defaults, JSON.parse(fs.readFileSync(settingsPath, 'utf8'))); }
  catch (e) { return defaults; }
}
function saveSettings() {
  try { fs.mkdirSync(path.dirname(settingsPath), { recursive: true }); fs.writeFileSync(settingsPath, JSON.stringify(settings, null, 2)); }
  catch (e) { logError('settings', e); }
}

// ---------------------------------------------------------------- opening things
// In test mode nothing is really opened; it's recorded so the tests can check it.
function openExternal(url) {
  if (TEST) { opened.push({ kind: 'external', target: url }); return Promise.resolve(); }
  return shell.openExternal(url);
}
async function openPath(p) {
  if (TEST) { opened.push({ kind: 'path', target: p }); return ''; }
  return shell.openPath(p);
}

async function openLink(link) {
  if (!link || !link.target) return { ok: false, message: 'Nothing to open.' };
  const t = String(link.target).trim();
  const sp = parseSpotifyLink(link.spotifyUri || t);
  if (sp) return openInSpotify(sp);
  if (link.type === 'url' || /^[a-z]+:\/\//i.test(t)) {
    if (!/^https?:\/\//i.test(t)) return { ok: false, message: 'Only web links that start with http:// or https:// can be opened.' };
    try { await openExternal(t); return { ok: true }; } catch (e) { return { ok: false, message: 'Couldn’t open the link: ' + e.message }; }
  }
  if (!fs.existsSync(t)) return { ok: false, message: `Can’t find “${t}”. It may have been moved or renamed.` };
  const err = await openPath(t);
  return err ? { ok: false, message: err } : { ok: true };
}

// Prefer the Spotify app (spotify: URI); fall back to the web player link.
async function openInSpotify(sp) {
  try { await openExternal(sp.uri); return { ok: true, message: 'Opened in Spotify.' }; }
  catch (e) {
    try { await openExternal(sp.url); return { ok: true, message: 'Opened in the Spotify web player.' }; }
    catch (e2) { return { ok: false, message: 'Couldn’t open Spotify: ' + e2.message }; }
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
  catch (e) { logError('coat', e); return false; }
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
    title: 'Tabby',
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

// Where panels go: just above the cat, on the monitor the cat is on.
function panelAnchor() {
  const box = cat.windowBox();
  const display = screen.getDisplayNearestPoint({ x: Math.round(cat.x), y: Math.round(cat.y - 10) });
  return { spriteTop: box.y + 50 * cat.scale, centerX: cat.x, area: display.workArea };
}

// ---------------------------------------------------------------- assistant wiring
function panelContext() {
  return Object.assign(assistant.snapshot(), {
    settings: {
      noteHotkey: settings.noteHotkey, hotkeyOk, spotifyClientId: settings.spotifyClientId,
      focusMinutes: settings.focusMinutes, breakMinutes: settings.breakMinutes, briefingAtStart: settings.briefingAtStart,
    },
    spotify: { connected: spotify.connected, redirectUri: REDIRECT_URI },
    platform: process.platform,
  });
}

let dataPush = null;
function pushData() { // coalesce many changes into one update per tick
  if (dataPush) return;
  dataPush = setImmediate(() => { dataPush = null; panels.broadcast('panel:data', panelContext()); refreshMenu(); });
}

function onAssistantEvent(ev, payload) {
  if (ev === 'alert') {
    cat.alert();
    panels.open('alert', payload || {});
  } else if (ev === 'launched') {
    panels.open('launched', payload);
  } else if (ev === 'focus') {
    cat.quiet = !!(payload && payload.phase === 'focus');
    if (payload && (payload.phase === 'break' || payload.phase === 'ended')) cat.stretchNow();
    if (payload && payload.phase !== 'stopped') panels.open('focus', {});
    else panels.close('focus');
    pushData();
  }
}

function registerHotkey(acc) {
  globalShortcut.unregisterAll();
  if (!acc) { hotkeyOk = false; return false; }
  try { hotkeyOk = globalShortcut.register(acc, () => openNoteBox()); }
  catch (e) { hotkeyOk = false; }
  return hotkeyOk;
}

function openNoteBox() { panels.open('note', {}); }

async function openReminderForm(params) {
  // "Remind me about this": if a web link is on the clipboard, offer it (the panel shows it's from the clipboard)
  const p = Object.assign({}, params || {});
  if (!p.id && !p.prefill) {
    let clip = '';
    try { clip = String((await clipboard.readText()) || '').trim(); } catch (e) { clip = ''; } // async since Electron 45
    if (/^https?:\/\/\S+$/i.test(clip) && clip.length < 2000) p.clipboardLink = clip;
  }
  panels.open('reminder', p);
}

// IPC: every panel request comes through here.
const handlers = {
  snapshot: () => panelContext(),
  'reminder:save': p => assistant.saveReminder(p),
  'reminder:delete': id => assistant.deleteReminder(id),
  'reminder:action': p => assistant.reminderAction(p.id, p.action, p.arg),
  'deadline:save': p => assistant.saveDeadline(p),
  'deadline:delete': id => assistant.deleteDeadline(id),
  'deadline:complete': p => assistant.completeDeadline(p.id, p.done),
  'deadline:remind': id => { const pre = assistant.reminderPrefillForDeadline(id); if (pre) panels.open('reminder', { prefill: pre }); return !!pre; },
  'workspace:save': p => assistant.saveWorkspace(p),
  'workspace:delete': id => assistant.deleteWorkspace(id),
  'workspace:launch': id => assistant.launchWorkspace(id),
  'session:finish': text => assistant.endSession(text),
  'note:save': p => assistant.saveNote(p),
  'note:delete': id => assistant.deleteNote(id),
  'notes:export': async (p, wc) => {
    const r = await dialog.showSaveDialog(panels.windowOf(wc), {
      title: 'Export notes', defaultPath: path.join(app.getPath('documents'), 'Tabby notes.md'),
      filters: [{ name: 'Markdown', extensions: ['md'] }],
    });
    if (r.canceled || !r.filePath) return null;
    fs.writeFileSync(r.filePath, assistant.notesMarkdown(p && p.tag));
    return r.filePath;
  },
  'backup:export': async (_p, wc) => {
    const r = await dialog.showSaveDialog(panels.windowOf(wc), {
      title: 'Back up Tabby data', defaultPath: path.join(app.getPath('documents'), `Tabby backup ${T.fmtDate(T.now()).replace(/\//g, '-')}.json`),
      filters: [{ name: 'JSON', extensions: ['json'] }],
    });
    if (r.canceled || !r.filePath) return null;
    fs.writeFileSync(r.filePath, JSON.stringify(store.data, null, 2));
    return r.filePath;
  },
  pick: async (p, wc) => {
    const props = p.type === 'folder' ? ['openDirectory'] : ['openFile'];
    const filters = p.type === 'app' ? [{ name: 'Programs', extensions: isMac ? ['app'] : ['exe', 'lnk', 'bat', 'cmd'] }, { name: 'All files', extensions: ['*'] }] : undefined;
    const r = await dialog.showOpenDialog(panels.windowOf(wc), { properties: props, filters });
    return r.canceled ? null : r.filePaths[0];
  },
  open: link => openLink(link),
  'clipboard:write': async text => { await clipboard.writeText(String(text || '')); return true; },
  'panel:open': p => { panels.open(p.view, p.params || {}); return true; },
  'reminder:form': async p => { await openReminderForm(p); return true; },
  'settings:set': p => {
    const allowed = ['spotifyClientId', 'focusMinutes', 'breakMinutes', 'briefingAtStart', 'noteHotkey'];
    if (!allowed.includes(p.key)) throw new Error('Unknown setting');
    if (p.key === 'noteHotkey') {
      const prev = settings.noteHotkey;
      if (!registerHotkey(p.value)) { registerHotkey(prev); throw new Error(`“${p.value}” is already used by another app or isn’t a valid shortcut.`); }
    }
    if (p.key === 'focusMinutes' || p.key === 'breakMinutes') p.value = Math.max(1, Math.min(180, Number(p.value) || 25));
    settings[p.key] = p.value;
    saveSettings();
    pushData();
    return true;
  },
  'spotify:connect': async () => { await spotify.connect(); pushData(); return true; },
  'spotify:disconnect': async () => { await spotify.disconnect(); pushData(); return true; },
  // what's playing in the Spotify app on this computer (no login, see media.js)
  'media:state': () => media.state(),
  'media:control': action => media.control(action),
  'media:share': async () => {
    const sh = shareText(await media.state());
    if (!sh) return null;
    await clipboard.writeText(sh.text);
    return sh.text;
  },
  'spotify:open': p => openInSpotify(parseSpotifyLink(p) || { uri: 'spotify:', url: 'https://open.spotify.com/' }),
  'spotify:play-workspace': id => { const ws = assistant.d.workspaces.find(w => w.id === id); return ws && ws.spotify ? (spotify.connected ? spotify.playContext(ws.spotify.uri) : openLink({ type: 'url', target: ws.spotify.url })) : null; },
  'focus:start': m => { assistant.startFocus(m || settings.focusMinutes); return true; },
  'focus:stop': () => { assistant.stopFocus(); return true; },
};

function setupIpc() {
  ipcMain.on('mouse', (e, type) => {
    if (type === 'down') cat.onMouseDown();
    else if (type === 'up') cat.onMouseUp();
    else if (type === 'menu') buildMenu().popup({ window: BrowserWindow.fromWebContents(e.sender) });
  });
  ipcMain.handle('tabby', async (e, channel, payload) => {
    const fn = handlers[channel];
    if (!fn) throw new Error('Unknown request ' + channel);
    try { return await fn(payload, e.sender); }
    catch (err) { if (!(err instanceof Error) || !err.message) logError('ipc:' + channel, err); throw err; }
  });
  ipcMain.on('panel:resize', (e, h) => panels.resize(e.sender, h));
  ipcMain.on('panel:close', e => panels.closeBy(e.sender));
}

// ---------------------------------------------------------------- tray + menu
function trayIcon() {
  return faceIcon(sheet, isMac ? 18 : 32);
}

function prettyHotkey(acc) {
  return String(acc || '').replace('CommandOrControl', isMac ? 'Cmd' : 'Ctrl').replace(/\+/g, '+');
}

function buildMenu() {
  const coats = coatPaths();
  const current = coats.findIndex(p => path.basename(p) === settings.coat);
  const next = coats.length > 1 ? coats[(current + 1) % coats.length] : null;
  const login = app.getLoginItemSettings();
  const d = assistant.d;
  const session = assistant.activeSession;
  const focus = assistant.focus;
  const dueNow = d.reminders.filter(r => r.status === 'pending' && r.alerting).length;

  const workspaces = d.workspaces.slice().sort((a, b) => a.name.localeCompare(b.name));
  const template = [
    { label: 'Tabby \u{1F43E}', enabled: false },
    { type: 'separator' },
    { label: 'Remind me about this…', click: () => { openReminderForm().catch(e => logError('reminder-form', e)); } },
    { label: 'What’s due next?', click: () => panels.open('deadlines', {}) },
    { label: 'Workspaces', submenu: [
      ...workspaces.map(ws => ({ label: 'Open “' + ws.name + '”', click: () => assistant.launchWorkspace(ws.id).catch(e => logError('launch', e)) })),
      ...(workspaces.length ? [{ type: 'separator' }] : []),
      { label: 'Manage workspaces…', click: () => panels.open('workspaces', {}) },
    ] },
  ];
  if (session) template.push({ label: `Finish “${session.name}” session…`, click: () => panels.open('handover', {}) });
  template.push(
    { label: 'Quick note', accelerator: hotkeyOk ? settings.noteHotkey : undefined, registerAccelerator: false, click: () => openNoteBox() },
    { label: focus ? (focus.phase === 'focus' ? `Focus: ends ${T.fmtTime(focus.endsAt)} — stop` : `Break until ${T.fmtTime(focus.endsAt)} — stop`) : `Start ${settings.focusMinutes}-min focus`,
      click: () => focus ? assistant.stopFocus() : assistant.startFocus(settings.focusMinutes) },
    { label: 'Music…', click: () => panels.open('music', {}) },
    { type: 'separator' },
    { label: dueNow ? `Reminders (${dueNow} due)…` : 'Reminders…', click: () => panels.open('reminders', {}) },
    { label: 'Notes…', click: () => panels.open('notes', {}) },
    { label: 'Today', click: () => panels.open('today', {}) },
    { label: 'Cat', submenu: [
      ...(next ? [{ label: '\u{1F431} Switch to ' + coatName(next), click: () => { useCoat(next); saveSettings(); refreshMenu(); } }] : []),
      { label: 'Call Tabby here', click: () => cat.callHere(screen.getCursorScreenPoint()) },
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
      ...(isMac ? [{ label: 'Show over fullscreen apps', type: 'checkbox', checked: settings.overFullscreen,
        click: (item) => {
          settings.overFullscreen = item.checked; saveSettings();
          for (const o of overlays.values()) o.win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: item.checked, skipTransformProcessType: true });
        } }] : []),
      { label: 'Hide Tabby', type: 'checkbox', checked: hidden, click: (item) => setHidden(item.checked) },
    ] },
    { label: 'Settings…', click: () => panels.open('settings', {}) },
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

function refreshMenu() { if (tray && assistant) tray.setContextMenu(buildMenu()); }

// Test helper: click a menu item by its label path, e.g. ['Workspaces', 'Open “C++ Lab”'].
function clickMenu(labels) {
  let items = buildMenu().items;
  let item = null;
  for (const label of labels) {
    item = items.find(i => i.label === label || i.label.startsWith(label));
    if (!item) throw new Error('No menu item ' + label);
    items = item.submenu ? item.submenu.items : [];
  }
  item.click();
  return item.label;
}

// ---------------------------------------------------------------- startup
async function start() {
  const launchedAt = T.now();
  settingsPath = path.join(app.getPath('userData'), 'settings.json');
  userCoatsDir = path.join(app.getPath('userData'), 'coats');
  bundledCoatsDir = path.join(__dirname, '..', 'sprites');
  settings = loadSettings();

  const coats = coatPaths();
  const preferred = coats.find(p => path.basename(p) === settings.coat);
  if (!coats.length || !(preferred && useCoat(preferred)) && !coats.some(p => useCoat(p))) {
    dialog.showErrorBox('Tabby', 'No sprite sheets found. Put a .json + .png pair in:\n' + userCoatsDir);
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

  // assistant
  store = new Store(path.join(app.getPath('userData'), 'data.json'));
  spotify = new Spotify({
    tokenFile: path.join(app.getPath('userData'), 'spotify-token.bin'),
    getClientId: () => settings.spotifyClientId,
    openExternal, log: logError,
  });
  await spotify.load();
  media = createMedia({ dir: path.join(app.getPath('userData'), 'bridge'), log: logError, fake: TEST && process.env.TABBY_MEDIA_MOCK === '1' });
  notifier = new Notifier({
    test: TEST, log: logError,
    onAction: (id, action) => assistant.reminderAction(id, action).then(r => {
      if (r && !r.ok && r.message) logError('reminder-action', r.message);
      if (action === 'show') panels.open('alert', {});
    }),
  });
  assistant = new Assistant({
    store, spotify, settings: () => settings, openLink,
    toast: r => notifier.reminder(r),
    simpleToast: (t, b) => notifier.simple(t, b),
    emit: onAssistantEvent,
  });
  panels = new Panels({ getAnchor: panelAnchor, getContext: panelContext, log: logError });
  store.onChange(pushData);
  notifier.init();
  setupIpc();
  registerHotkey(settings.noteHotkey);

  tray = new Tray(trayIcon());
  tray.setToolTip('Tabby the cat');
  refreshMenu();
  tray.on('double-click', () => cat.callHere(screen.getCursorScreenPoint()));

  lastTick = performance.now();
  tick();

  // reminders: missed ones once at launch, then a light check every few seconds
  setTimeout(() => {
    const missed = assistant.collectMissed(launchedAt);
    assistant.checkReminders();
    if (settings.briefingAtStart && !TEST) panels.open('today', { auto: true });
    if (TEST) global.__tabby.missedAtStart = missed.map(r => r.id);
  }, TEST ? 800 : 2500);
  setInterval(() => assistant.checkReminders(), 5000);

  if (TEST) {
    global.__tabby = {
      T, store, assistant, panels, cat, spotify, media, notifier, opened, clickMenu, settings: () => settings,
      registerHotkey, hotkeyOk: () => hotkeyOk, handlers, onAssistantEvent,
      hotkeyRegistered: () => globalShortcut.isRegistered(settings.noteHotkey),
      setClock: ms => { T.setOffset(ms); pushData(); assistant.checkReminders(); assistant.checkFocus(); },
      dataFile: store.file,
    };
  }
}
