'use strict';
// Tabby - a little cat that lives on your desktop (Windows + macOS).
//
// Architecture: one transparent, always-on-top, click-through overlay window per monitor, covering
// that monitor's work area (everything except the taskbar / Dock / menu bar). The cat's brain runs
// here in the main process; each overlay just draws the state it is sent. Click-through is switched
// off only while the cursor is over the cat's body, so the rest of the screen stays fully usable.

const { app, BrowserWindow, screen, Tray, Menu, ipcMain, shell } = require('electron');
const path = require('path');
const fs = require('fs');
const { findSheets, loadSheet, sheetForRenderer, faceIcon, coatName } = require('./sprites');
const { Cat } = require('./cat');

const isMac = process.platform === 'darwin';
const SIZES = { Small: 0.42, Medium: 0.58, Large: 0.8 };

let settings, settingsPath, userCoatsDir, bundledCoatsDir;
let sheet = null;
let cat = null;
let tray = null;
let hidden = false;
const overlays = new Map(); // displayId -> { win, area, ready, ignoring, drawing }

// On Windows, a full-screen transparent window composited on the GPU costs ~2x the memory and
// more CPU than simply drawing one small sprite in software (measured: ~730 MB/17% vs ~400 MB/10%).
if (process.platform === 'win32') app.disableHardwareAcceleration();

if (!app.requestSingleInstanceLock()) {
  app.quit(); // only one cat at a time
} else {
  if (isMac && app.dock) app.dock.hide(); // no Dock icon: Tabby lives in the menu bar
  app.whenReady().then(start);
  app.on('window-all-closed', () => { /* keep running from the tray */ });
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
  const defaults = { size: 'Medium', coat: '', chase: true, overFullscreen: false };
  try { return Object.assign(defaults, JSON.parse(fs.readFileSync(settingsPath, 'utf8'))); }
  catch (e) { return defaults; }
}
function saveSettings() {
  try { fs.mkdirSync(path.dirname(settingsPath), { recursive: true }); fs.writeFileSync(settingsPath, JSON.stringify(settings, null, 2)); }
  catch (e) { console.error(e); }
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

function tick() {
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
    if (!o.ready) continue;
    const a = o.area;
    const hit = b.x - m < a.x + a.width && b.x + b.w + m > a.x && b.y - m < a.y + a.height && b.y + b.h + m > a.y;
    if (hit || o.drawing) { o.win.webContents.send('state', hit ? st : null); o.drawing = hit; }
  }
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
    { label: 'Tabby \u{1F43E}', enabled: false },
    { type: 'separator' },
  ];
  if (next) template.push({ label: '\u{1F431} Switch to ' + coatName(next), click: () => { useCoat(next); saveSettings(); refreshMenu(); } });
  template.push(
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
  );
  if (isMac) template.push({ label: 'Show over fullscreen apps', type: 'checkbox', checked: settings.overFullscreen,
    click: (item) => {
      settings.overFullscreen = item.checked; saveSettings();
      for (const o of overlays.values()) o.win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: item.checked, skipTransformProcessType: true });
    } });
  template.push(
    { label: 'Hide Tabby', type: 'checkbox', checked: hidden, click: (item) => setHidden(item.checked) },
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

// ---------------------------------------------------------------- startup
function start() {
  settingsPath = path.join(app.getPath('userData'), 'settings.json');
  userCoatsDir = path.join(app.getPath('userData'), 'coats');
  bundledCoatsDir = path.join(__dirname, '..', 'sprites');
  settings = loadSettings();

  const coats = coatPaths();
  const preferred = coats.find(p => path.basename(p) === settings.coat);
  if (!coats.length || !(preferred && useCoat(preferred)) && !coats.some(p => useCoat(p))) {
    const { dialog } = require('electron');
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

  ipcMain.on('mouse', (e, type) => {
    if (type === 'down') cat.onMouseDown();
    else if (type === 'up') cat.onMouseUp();
    else if (type === 'menu') buildMenu().popup({ window: BrowserWindow.fromWebContents(e.sender) });
  });

  tray = new Tray(trayIcon());
  tray.setToolTip('Tabby the cat');
  refreshMenu();
  tray.on('double-click', () => cat.callHere(screen.getCursorScreenPoint()));

  lastTick = performance.now();
  tick();
}
