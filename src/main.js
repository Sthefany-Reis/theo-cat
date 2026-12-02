'use strict';
// Theo - a little cat that lives on your Windows desktop, with Spotify controls and
// "Ask Theo": Theo's own chat, answered by Gemini with the user's own free API key.
//
// Architecture: one transparent, always-on-top, click-through overlay window per monitor, covering
// that monitor's work area (everything except the taskbar). The cat's brain runs
// here in the main process; each overlay just draws the state it is sent. Click-through is switched
// off only while the cursor is over the cat's body, so the rest of the screen stays fully usable.
// The Music card and Ask Theo are ordinary windows opened next to the cat. Theo itself never calls
// an AI service and stores no keys.

const { app, BrowserWindow, screen, Tray, Menu, ipcMain, shell, dialog, clipboard, nativeTheme, Notification, globalShortcut, powerMonitor } = require('electron');
const path = require('path');
const fs = require('fs');
const { findSheets, loadSheet, sheetForRenderer, faceIcon, coatName } = require('./sprites');
const { Cat } = require('./cat');
const { Toy } = require('./toy');
const { createMedia } = require('./media');
const { migrateUserData, COAT_RENAMES } = require('./migrate');
const { KeyStore } = require('./keystore');
const { GeminiChat } = require('./gemini');
const { FocusTimer, clock } = require('./focus');
const { Usage } = require('./usage');
const { remember } = require('./recent');
const { parseReminder, looksLikeReminder, whenText, Reminders, calendarLink } = require('./remind');
const { createWake, ARG: WAKE_ARG } = require('./wake');

const SIZES = { Small: 0.42, Medium: 0.58, Large: 0.8 };
const TEST = process.env.THEO_TEST === '1';

// Tests use their own data folder, a pretend Spotify and a local stand-in for Google's Gemini API.
if (TEST && process.env.THEO_USER_DATA) app.setPath('userData', process.env.THEO_USER_DATA);
// The app was called "Tabby": bring its settings and coats over on the first start.
if (!TEST) migrateUserData(path.join(app.getPath('appData'), 'Tabby'), app.getPath('userData'));

let settings, settingsPath, bundledCoatsDir;
let sheet = null;
let cat = null;
let toy = null;
let tray = null;
let hidden = false;
let media = null;
let chatWin = null, musicWin = null, helpWin = null, focusWin = null, settingsWin = null, remindWin = null;
let reminders = null;    // "remind me at 3pm to …" (src/remind.js)
let wake = null;         // opens Theo for the next reminder if he's closed then (src/wake.js)
const wakeLog = [];      // test mode: what would have been sent to Task Scheduler
let chatBounds = null;   // where the user left the chat window (this session)
let chatDraft = '';      // unsent question, kept if the window is closed and reopened
let recent = [], recentPath = null; // recent questions, newest first (this computer only)
let keys = null, talk = null, usage = null;   // the user's Gemini key, Theo's own chat, today's use
const overlays = new Map(); // displayId -> { win, area, ready, ignoring, drawing }
const opened = [];          // test mode: links that would have been opened

// On Windows, a full-screen transparent window composited on the GPU costs ~2x the memory and
// more CPU than simply drawing one small sprite in software (measured: ~730 MB/17% vs ~400 MB/10%).
if (process.platform === 'win32') app.disableHardwareAcceleration();

// Theo's chime plays without a click first (it's his own sound, at a reminder or the focus timer).
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');

if (!app.requestSingleInstanceLock()) {
  app.quit(); // only one cat at a time
} else {
  app.whenReady().then(start);
  // Opening Theo again while he's already running (Start menu, desktop, taskbar): bring him back
  // into view, even if he was hidden, dropping in near the mouse pointer.
  app.on('second-instance', (e, argv) => {
    // Task Scheduler opening Theo for a reminder while he's already running: he delivers it himself
    if (cat && !(argv || []).includes(WAKE_ARG)) callBack();
  });
  app.on('window-all-closed', () => { /* keep running from the tray */ });
  app.on('will-quit', () => { if (media) media.stop(); try { globalShortcut.unregisterAll(); } catch (e) { /* not ready */ } });
}

// ---------------------------------------------------------------- error log (userData/error.log)
function logError(where, err) {
  try {
    const file = path.join(app.getPath('userData'), 'error.log');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    // keep it small: past 1 MB, the old part moves to error.old.log (replacing an older one)
    try { if (fs.statSync(file).size > 1024 * 1024) fs.renameSync(file, path.join(path.dirname(file), 'error.old.log')); } catch (e) { /* no log yet */ }
    fs.appendFileSync(file, `${new Date().toISOString()} [${where}] ${err && err.stack ? err.stack : err}\n`);
  } catch (e) { /* nowhere left to report */ }
}
process.on('uncaughtException', e => logError('main', e));
process.on('unhandledRejection', e => logError('main', e));

// ---------------------------------------------------------------- settings
// Unknown keys (e.g. from older versions, when the app was "Tabby") are kept as they are, so older
// data is never lost.
function loadSettings() {
  // restSide: 'right' | 'left' | 'off' (where he rests when not in use)
  const defaults = { size: 'Medium', coat: '', chase: true, toy: true, restSide: 'right',
    focusMinutes: 25, breakMinutes: 5, musicReacts: true, nowPlaying: true,
    shortcuts: true,     // Ctrl+Alt+T opens Ask Theo from anywhere
    quiet: false,        // quiet mode: no chasing, music notes, dancing, song names or toy play
    breakNudge: 0, sounds: true };     // gentle "look away" nudges every N minutes (0 = off)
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
// Theo has two coats (looks), both in /sprites: Classic Theo and Theo Clear.
function coatPaths() {
  const byName = new Map();
  for (const p of findSheets([bundledCoatsDir])) byName.set(path.basename(p).toLowerCase(), p);   // his two built-in coats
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

// Theo was opened again: show him (if hidden) and have him drop in near the mouse pointer.
function callBack() {
  if (hidden) setHidden(false);
  cat.noteUse();
  cat.callHere(screen.getCursorScreenPoint());
  cat.spawnHeart();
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
  const c = cat.cursor;
  // over one of Theo's own windows (Ask Theo, Settings…): clicks go to the window, even if he's
  // standing in front of it, so he never blocks a button like Send
  const onOwnWindow = [chatWin, musicWin, helpWin, focusWin, settingsWin, remindWin].some(w => {
    if (!w || w.isDestroyed() || !w.isVisible() || w.isMinimized()) return false;
    const b = w.getBounds();
    return c.x >= b.x && c.x < b.x + b.width && c.y >= b.y && c.y < b.y + b.height;
  });
  const over = cat.mouseDown || toy.held || (!onOwnWindow && (cat.isOver(c) ||
    (toy.enabled && toy.contains(c, 20))));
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
  const m = 180;   // room for a "now playing" bubble, which is wider than Theo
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
  // open above a standing Theo, not down on the taskbar where he walks (he'd cover the window's
  // bottom, where the typing box and buttons are); shrink it a little if the screen is short
  const clear = Math.round(cat.standHeight()) + 10;
  const bottom = a.y + a.height - clear;
  h = Math.min(h, Math.max(200, bottom - a.y - 4));
  const y = Math.max(a.y + 4, bottom - h);
  return { x: Math.round(x), y: Math.round(y), width: w, height: Math.min(h, a.height - 8) };
}

// Theo's face on a soft background: the icon of the app, its installer and all of Theo's windows.
const APP_ICON = path.join(__dirname, '..', 'build', 'icon.png');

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
  // starts at a quarter of the screen: half its width and half its height
  const a = screen.getDisplayNearestPoint({ x: Math.round(cat.x), y: Math.round(cat.y - 10) }).workArea;
  const bounds = chatBounds || besideCat(Math.max(340, Math.round(a.width / 2)), Math.max(320, Math.round(a.height / 2)));
  chatWin = new BrowserWindow(Object.assign({}, bounds, {
    minWidth: 320, minHeight: 340, frame: false, resizable: true, show: false,
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#111827' : '#f7f9fc', // matches the chat's blue theme
    title: 'Ask Theo', icon: APP_ICON, fullscreenable: false,
    webPreferences: uiPrefs(),
  }));
  guard(chatWin, 'chat');
  chatWin.once('ready-to-show', () => { chatWin.show(); chatWin.focus(); });
  chatWin.on('close', () => { chatBounds = chatWin.getBounds(); });
  chatWin.on('closed', () => { chatWin = null; });
  chatWin.loadFile(path.join(__dirname, 'ui', 'chat.html'));
  return chatWin;
}

function toChat(channel, payload) {
  if (chatWin && !chatWin.isDestroyed()) chatWin.webContents.send(channel, payload);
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
    minWidth: 360, minHeight: 360, frame: false, resizable: true, show: false, title: 'How to use Theo', icon: APP_ICON,
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#2a231e' : '#fffaf4', fullscreenable: false,
    webPreferences: uiPrefs(),
  });
  guard(helpWin, 'help');
  helpWin.once('ready-to-show', () => { helpWin.show(); helpWin.focus(); });
  helpWin.on('closed', () => { helpWin = null; });
  helpWin.loadFile(path.join(__dirname, 'ui', 'welcome.html'));
  return helpWin;
}

// ---------------------------------------------------------------- focus timer
// A focus session: Theo naps (at his resting spot) until it's break time, then wakes up, stretches
// and a Windows notification says so. The small focus card shows the time left.
const focus = new FocusTimer();
const notices = [];          // test mode: notifications that would have been shown
let testLogin = false;       // test mode: "Start with Windows" without touching the real setting

const chimes = [];           // test mode: chimes that would have played
// Theo's own chime ('reminder' | 'focus' | 'break'), played by one of his overlay windows.
function chime(kind) {
  if (settings.sounds === false) return;
  if (TEST) chimes.push(kind);
  const o = [...overlays.values()].find(w => w.ready && !w.win.isDestroyed());
  if (o) o.win.webContents.send('chime', kind);
}
function notify(title, body, sound) {
  if (sound) chime(sound);
  if (TEST) { notices.push({ title, body }); return; }
  // with Theo's chime on, the notification itself stays silent (no double sound)
  try { if (Notification.isSupported()) new Notification({ title, body, icon: APP_ICON, silent: !!sound && settings.sounds !== false }).show(); }
  catch (e) { logError('notify', e); }
}

function focusView() {
  const v = focus.view(Date.now());
  return Object.assign(v, { clock: clock(v.msLeft), focusMinutes: settings.focusMinutes, breakMinutes: settings.breakMinutes });
}
function toWin(win, channel, payload) { if (win && !win.isDestroyed()) win.webContents.send(channel, payload); }
function focusChanged() {
  toWin(focusWin, 'focus:update', focusView());
  // a small clock above Theo while a focus session or break is running
  const fv = focus.view(Date.now());
  cat.label = fv.phase === 'idle' ? '' : `${fv.phase === 'focus' ? '⏱' : '☕'} ${clock(fv.msLeft)}${fv.paused ? ' ⏸' : ''}`;
  if (tray) {
    const v = focus.view(Date.now());
    tray.setToolTip(v.phase === 'idle' ? 'Theo the cat' : `Theo · ${v.phase === 'focus' ? 'Focus' : 'Break'} ${clock(v.msLeft)} left${v.paused ? ' (paused)' : ''}`);
  }
}
function focusTick() {
  const ev = focus.tick(Date.now(), settings.breakMinutes);
  if (ev === 'focus-done') {
    cat.breakTime();
    notify('Time for a break! 🐾', `Nice work. Take ${settings.breakMinutes} minutes: stretch, have some water. Theo’s up too.`, 'focus');
    refreshMenu();
  } else if (ev === 'break-done') {
    cat.spawnHeart();
    notify('Break’s over', 'Ready for another focus session? Start it from the focus timer.', 'break');
    refreshMenu();
  }
  if (focus.phase !== 'idle' || ev) focusChanged();
}
function startFocus() {
  focus.start(settings.focusMinutes, Date.now());
  cat.noteUse(); cat.startFocus();
  focusChanged(); refreshMenu();
}
function stopFocus() { focus.stop(); cat.stopFocus(); focusChanged(); refreshMenu(); }

function openFocus() {
  if (focusWin && !focusWin.isDestroyed()) { focusWin.show(); focusWin.focus(); return focusWin; }
  focusWin = new BrowserWindow(Object.assign({}, besideCat(340, 268), {
    frame: false, transparent: true, backgroundColor: '#00000000', hasShadow: false, resizable: false,
    maximizable: false, minimizable: false, fullscreenable: false, skipTaskbar: true, alwaysOnTop: true,
    show: false, title: 'Focus timer', icon: APP_ICON,
    webPreferences: uiPrefs(),
  }));
  focusWin.setAlwaysOnTop(true, 'screen-saver');
  guard(focusWin, 'focus');
  focusWin.once('ready-to-show', () => { focusWin.show(); focusWin.moveTop(); });
  focusWin.on('closed', () => { focusWin = null; });
  focusWin.loadFile(path.join(__dirname, 'ui', 'focus.html'));
  return focusWin;
}

// ---------------------------------------------------------------- Theo reacts to music
// Every few seconds (unless switched off in Settings), check what the Spotify app is playing: while
// music plays, notes float up and he hops along; a new song gets a "now playing" bubble.
let musicSong = '', musicBusy = false, musicShown = '';
async function musicPoll() {
  if (settings.musicReacts === false) { cat.setMusic(false); return; }
  if (musicBusy || hidden) return;
  musicBusy = true;
  try {
    const st = await media.state();
    const playing = !!(st && st.ok && st.playing);
    cat.setMusic(playing);
    const song = playing && st.title ? `${st.title}${st.artist ? ' — ' + st.artist : ''}` : '';
    cat.song = song;   // shown while the mouse is over Theo
    if (song && song !== musicSong && settings.nowPlaying !== false && !settings.quiet) { cat.showSong(song); musicShown = song; }
    if (song) musicSong = song;   // paused and resumed: the same song isn't announced again
  } catch (e) { logError('music', e); }
  finally { musicBusy = false; }
}

// ---------------------------------------------------------------- reminders
// "remind me at 3pm to submit the form": when it's time, Theo gets up, shows a bubble, and a Windows
// notification appears. Saved on this computer only; ones missed while Theo wasn't running are
// delivered (marked as missed) the next time he starts.
function reminderView() {
  const now = Date.now();
  return { list: reminders.upcoming().map(r => ({ id: r.id, text: r.text, when: whenText(r.at, now) })) };
}
function remindChanged() { toWin(remindWin, 'remind:update', reminderView()); refreshMenu(); syncWake(); }
function syncWake() {
  if (!wake || !reminders) return;
  const next = reminders.upcoming()[0];
  wake.set(next ? next.at : null).catch(e => logError('wake', e));
}
function addReminder(text) {
  const p = parseReminder(text, Date.now());
  if (!p.ok) return p;
  const reminder = reminders.add(p.at, p.text);
  remindChanged();
  return { ok: true, reminder };
}
function remindTick() {
  const now = Date.now();
  for (const r of reminders.due(now)) {
    const late = now - r.at > 2 * 60000 ? ` (missed: it was due ${whenText(r.at, now).replace(' today', '')})` : '';
    cat.remind('⏰ ' + r.text);
    notify('⏰ Reminder from Theo', r.text + late, 'reminder');
    remindChanged();
  }
}
function openReminders() {
  if (remindWin && !remindWin.isDestroyed()) { remindWin.show(); remindWin.focus(); return remindWin; }
  remindWin = new BrowserWindow(Object.assign({}, besideCat(380, 360), {
    frame: false, transparent: true, backgroundColor: '#00000000', hasShadow: false, resizable: false,
    maximizable: false, minimizable: false, fullscreenable: false, skipTaskbar: true, alwaysOnTop: true,
    show: false, title: 'Reminders', icon: APP_ICON,
    webPreferences: uiPrefs(),
  }));
  remindWin.setAlwaysOnTop(true, 'screen-saver');
  guard(remindWin, 'reminders');
  remindWin.once('ready-to-show', () => { remindWin.show(); remindWin.focus(); });
  remindWin.on('closed', () => { remindWin = null; });
  remindWin.loadFile(path.join(__dirname, 'ui', 'reminders.html'));
  return remindWin;
}

// ---------------------------------------------------------------- shortcuts
// Ctrl+Alt+T opens Ask Theo from anywhere.
const SHORTCUTS = { ask: 'CommandOrControl+Alt+T' };
let shortcutTaken = [];   // shortcuts another app already uses
function registerShortcuts() {
  shortcutTaken = [];
  if (TEST) return;                               // the tests call the actions directly
  globalShortcut.unregisterAll();
  if (settings.shortcuts === false) return;
  const set = (acc, fn) => { try { if (!globalShortcut.register(acc, fn)) shortcutTaken.push(acc); } catch (e) { shortcutTaken.push(acc); } };
  set(SHORTCUTS.ask, () => { cat.noteUse(); openChat(); });
  if (shortcutTaken.length) logError('shortcuts', 'already used by another app: ' + shortcutTaken.join(', '));
}

// ---------------------------------------------------------------- gentle break nudges
// Every N minutes of computer use (not counting time away, or focus sessions, which have their own
// breaks), Theo stretches and suggests looking away from the screen for 20 seconds.
let nudgeUsed = 0;        // seconds of use since the last nudge
let testIdle = 0;         // test mode: seconds since the last key press or mouse move
function nudgeTick(seconds) {
  if (!settings.breakNudge || settings.quiet || focus.phase !== 'idle') { nudgeUsed = 0; return; }
  let away = 0;
  try { away = TEST ? testIdle : powerMonitor.getSystemIdleTime(); } catch (e) { /* unknown: count it as use */ }
  if (away >= 300) { nudgeUsed = 0; return; }   // away for 5+ minutes: that was a break
  nudgeUsed += seconds;
  if (nudgeUsed < settings.breakNudge * 60) return;
  nudgeUsed = 0;
  if (hidden) notify('Time to rest your eyes 👀', 'Look at something far away for 20 seconds.');
  else cat.nudge();
}

// ---------------------------------------------------------------- settings (one place)
const CHOICES = {
  size: Object.keys(SIZES), restSide: ['right', 'left', 'off'],
};
// Minutes you can type in Settings: [lowest, highest] (break nudges: 0 = off).
const MINUTES = { focusMinutes: [1, 240], breakMinutes: [1, 120], breakNudge: [0, 240] };
function minutesOk(key, value) {
  const n = Number(value);
  if (value === '' || value === null || !Number.isFinite(n)) return null;
  const m = Math.round(n), [lo, hi] = MINUTES[key];
  return m >= lo && m <= hi ? m : null;
}
function loginOn() { return TEST ? testLogin : app.getLoginItemSettings().openAtLogin; }
function setLogin(on) {
  if (TEST) { testLogin = on; return; }
  // the Windows "portable" build runs from a temp folder; point at the real .exe instead
  app.setLoginItemSettings({ openAtLogin: on, path: process.env.PORTABLE_EXECUTABLE_FILE || process.execPath });
}

// Changes one setting, from the Settings window or the menu. Returns false for a value that isn't allowed.
function applySetting(key, value) {
  switch (key) {
    case 'size':
      if (!CHOICES.size.includes(value)) return false;
      settings.size = value; cat.setScale(SIZES[value]); toy.setScale(SIZES[value]); break;
    case 'coat': {
      const p = coatPaths().find(c => path.basename(c) === value);
      if (!p || !useCoat(p)) return false;
      break;
    }
    case 'chase': settings.chase = !!value; cat.chaseEnabled = !!value; if (!value) cat.chaseUntil = 0; break;
    case 'toy': settings.toy = !!value; setToy(!!value); break;
    case 'restSide':
      if (!CHOICES.restSide.includes(value)) return false;
      settings.restSide = value; cat.restSide = value; break;
    case 'focusMinutes': case 'breakMinutes': {
      const n = minutesOk(key, value);
      if (n === null) return false;
      settings[key] = n; focusChanged(); break;
    }
    case 'musicReacts': settings.musicReacts = !!value; if (!value) cat.setMusic(false); break;
    case 'nowPlaying': settings.nowPlaying = !!value; break;
    case 'quiet': settings.quiet = !!value; cat.setQuiet(!!value); break;
    case 'sounds': settings.sounds = !!value; if (value) chime('reminder'); break;   // a sample when switched on
    case 'shortcuts': settings.shortcuts = !!value; registerShortcuts(); break;
    case 'breakNudge': {
      const n = minutesOk(key, value);
      if (n === null) return false;
      settings.breakNudge = n; nudgeUsed = 0; break;
    }
    case 'startWithWindows': setLogin(!!value); refreshMenu(); return true;
    default: return false;
  }
  saveSettings(); refreshMenu();
  return true;
}

function settingsView() {
  return {
    values: {
      size: settings.size, coat: settings.coat, chase: settings.chase !== false, toy: settings.toy !== false,
      restSide: settings.restSide, focusMinutes: settings.focusMinutes, breakMinutes: settings.breakMinutes,
      musicReacts: settings.musicReacts !== false, nowPlaying: settings.nowPlaying !== false, startWithWindows: loginOn(),
      quiet: !!settings.quiet, sounds: settings.sounds !== false, shortcuts: settings.shortcuts !== false, breakNudge: settings.breakNudge || 0,
    },
    choices: { sizes: CHOICES.size, coats: coatPaths().map(p => ({ file: path.basename(p), name: coatName(p) })), minutes: MINUTES },
    hasKey: keys.hasKey, recentCount: recent.length, version: app.getVersion(), weatherPlace: typeof settings.weatherPlace === 'string' ? settings.weatherPlace : null,
    shortcutTaken: shortcutTaken.map(s => s.replace('CommandOrControl', 'Ctrl')), reminders: reminders.upcoming().length,
  };
}

function openSettings(section) {
  if (settingsWin && !settingsWin.isDestroyed()) {
    if (section) settingsWin.webContents.executeJavaScript(`(() => { const e = document.getElementById(${JSON.stringify(section)}); if (e) e.scrollIntoView(); })()`).catch(() => {});
    settingsWin.show(); settingsWin.focus(); return settingsWin;
  }
  const a = screen.getPrimaryDisplay().workArea, w = 520, h = Math.min(720, a.height - 40);
  settingsWin = new BrowserWindow({
    x: Math.round(a.x + (a.width - w) / 2), y: Math.round(a.y + (a.height - h) / 2), width: w, height: h,
    minWidth: 380, minHeight: 360, frame: false, resizable: true, show: false, title: 'Theo’s settings', icon: APP_ICON,
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#2a231e' : '#fffaf4', fullscreenable: false,
    webPreferences: uiPrefs(),
  });
  guard(settingsWin, 'settings');
  settingsWin.once('ready-to-show', () => { settingsWin.show(); settingsWin.focus(); });
  settingsWin.on('closed', () => { settingsWin = null; });
  settingsWin.loadFile(path.join(__dirname, 'ui', 'settings.html'), section ? { hash: section } : undefined);
  return settingsWin;
}

function openMusic() {
  if (musicWin && !musicWin.isDestroyed()) { musicWin.show(); musicWin.focus(); return musicWin; }
  musicWin = new BrowserWindow(Object.assign({}, besideCat(376, 232), {
    frame: false, transparent: true, backgroundColor: '#00000000', hasShadow: false, resizable: false,
    maximizable: false, minimizable: false, fullscreenable: false, skipTaskbar: true, alwaysOnTop: true,
    show: false, title: 'Music', icon: APP_ICON,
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
  'chat:init': () => ({ draft: chatDraft, recent, hasKey: keys.hasKey, talk: talk.view(), busy: talk.busy, usage: usage.view(Date.now()) }),
  // ---- reminders
  'remind:list': () => reminderView(),
  'remind:add': text => { const r = addReminder(text); return Object.assign({ ok: r.ok, message: r.message, added: r.reminder ? { text: r.reminder.text, when: whenText(r.reminder.at) } : null }, reminderView()); },
  'remind:calendar': id => {
    const r = reminders.upcoming().find(x => x.id === String(id));
    return r ? openExternal(calendarLink(r)).then(() => ({ ok: true })) : { ok: false };
  },
  'remind:remove': id => { reminders.remove(String(id)); remindChanged(); return reminderView(); },
  'chat:draft': text => { chatDraft = String(text || '').slice(0, 100000); return true; },
  'chat:clear-recent': () => { recent = []; try { fs.rmSync(recentPath, { force: true }); } catch (e) { logError('recent', e); } return recent; },
  // Theo's own chat (Gemini API, the user's own free key): every answer appears right in it
  'talk:send': async text => {
    const q = String(text || '').trim();
    // "remind me at 3pm to …" is for Theo himself: set the reminder, nothing goes to Google
    if (q && looksLikeReminder(q)) {
      cat.noteUse(); chatDraft = '';
      const r = addReminder(q);
      talk.note(q, r.ok ? `⏰ Got it! I’ll remind you **${whenText(r.reminder.at)}**: ${r.reminder.text}` : `🤔 ${r.message}`);
      return { ok: true, local: true, recent, usage: usage.view(Date.now()) };
    }
    if (q && keys.hasKey) { recent = remember(recent, q); saveRecent(); cat.noteUse(); chatDraft = ''; }
    const r = await talk.send(q);
    if ((r.ok && !r.notAsked) || r.kept) usage.answered(Date.now());   // a question Google answered (even if stopped)
    else if (r.code === 'rate' && r.daily) usage.hitLimit(Date.now());   // only a real daily limit (every free model tried)
    return Object.assign({ recent, usage: usage.view(Date.now()) }, r);
  },
  'talk:stop': () => { talk.stop(); return true; },
  'talk:new': () => { talk.newChat(); return true; },
  'key:save': async key => {
    const k = String(key || '').trim();
    if (!k) return { ok: false, message: 'Paste your API key first.' };
    const v = await talk.validateKey(k);
    if (!v.ok) return v;
    try { await keys.save(k); } catch (e) { return { ok: false, message: e.message }; }
    return { ok: true };
  },
  'key:clear': () => { talk.stop(); keys.clear(); return true; },
  'open-studio': () => openExternal('https://aistudio.google.com/apikey').then(() => true),
  'open-limits': () => openExternal(usage.view(Date.now()).limitsPage).then(() => true),
  // links in answers open in the normal browser (only web links)
  'open-link': url => /^https?:\/\//i.test(String(url || '')) ? openExternal(String(url)).then(() => true) : false,
  'clipboard:write': async text => { await clipboard.writeText(String(text || '')); return true; },
  // ---- Music (the Spotify app on this computer)
  'media:state': () => media.state(),
  'media:control': action => { cat.noteUse(); return media.control(action); },
  'media:open': () => openSpotify(),
  'media:open-web': () => openExternal('https://open.spotify.com/').then(() => ({ ok: true })),
  'media:open-youtube': () => openExternal('https://www.youtube.com/').then(() => ({ ok: true })),
  // ---- shared
  // ---- How to use Theo
  'help:done': () => {
    settings.welcomeShown = app.getVersion(); saveSettings();   // seen for this version
    if (helpWin && !helpWin.isDestroyed()) helpWin.close();
    return true;
  },
  'help:ask': () => { openChat(); return true; },
  // ---- focus timer
  'focus:state': () => focusView(),
  'focus:start': () => { startFocus(); return focusView(); },
  'focus:pause': () => { focus.pause(Date.now()); focusChanged(); return focusView(); },
  'focus:resume': () => { focus.resume(Date.now()); focusChanged(); return focusView(); },
  'focus:stop': () => { stopFocus(); return focusView(); },
  'focus:skip-break': () => { startFocus(); return focusView(); },
  // ---- settings
  'settings:get': () => settingsView(),
  'settings:set': p => Object.assign({ ok: applySetting(p && p.key, p && p.value) }, settingsView()),
  'settings:open-ask': () => { openChat(); return true; },
  'settings:forget-place': () => { delete settings.weatherPlace; if (talk && talk.weather) talk.weather.place = null; saveSettings(); return true; },
  'settings:open-help': () => { openHelp(); return true; },
  'settings:open-focus': () => { openFocus(); return true; },
  'settings:open-reminders': () => { openReminders(); return true; },
  'settings:open-focus-lengths': () => { openSettings('focus'); return true; },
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
      // the ball wins when the press is on it, even right beside or in front of Theo (it's the
      // smaller target, so a press on it is meant for it), and also the ball in his paws as he plays
      if (toy.enabled && (toy.contains(c, 20) || cat.takeDrawnBall(c))) { toy.grab(c); cat.noteUse(); }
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

// Theo's right-click (and tray) menu: just the everyday things. Everything else (size, coat,
// chase, toy, resting spot, Start with Windows, …) is in Settings.
function buildMenu() {
  const n = reminders ? reminders.upcoming().length : 0;
  const keysHint = settings.shortcuts !== false ? { accelerator: SHORTCUTS.ask, registerAccelerator: false } : {};
  const template = [
    { label: 'Theo \u{1F43E}', enabled: false },
    { type: 'separator' },
    Object.assign({ label: '\u{1F4AC} Ask Theo…', click: () => openChat() }, keysHint),
    { label: '\u{1F3B5} Music…', click: () => openMusic() },
    { label: focus.phase === 'idle' ? '⏱ Focus timer…' : `⏱ Focus timer (${focus.phase === 'focus' ? 'focusing' : 'break'})…`, click: () => openFocus() },
    { label: n ? `⏰ Reminders (${n})…` : '⏰ Reminders…', click: () => openReminders() },
    { type: 'separator' },
    { label: 'Call Theo here', click: () => cat.callHere(screen.getCursorScreenPoint()) },
    { label: "Let's play!", click: () => cat.play() },
    { label: 'Time for a nap', click: () => cat.nap() },
    { type: 'separator' },
    { label: '🤫 Quiet mode', type: 'checkbox', checked: !!settings.quiet, click: (item) => applySetting('quiet', item.checked) },
    { label: 'Hide Theo', type: 'checkbox', checked: hidden, click: (item) => setHidden(item.checked) },
    { type: 'separator' },
    { label: '⚙ Settings…', click: () => openSettings() },
    { label: '❓ How to use Theo…', click: () => openHelp() },
    { label: 'Say goodbye (quit)', click: () => app.quit() },
  ];
  return Menu.buildFromTemplate(template);
}

// The toy appears next to Theo when switched on, and disappears when switched off.
function setToy(on) {
  // put away mid-game (chasing it, or playing with it in his paws): stop playing, so the ball
  // isn't left drawn in his paws, or hidden when it comes back
  if (!on && (cat.state === 'ToyChase' || cat.state === 'ToyPlay')) cat.goTo('Idle', 2);
  toy.enabled = on;
  if (on) { toy.hidden = false; toy.place(cat.x + (cat.x > (cat.minX + cat.maxX) / 2 ? -1 : 1) * 140 * cat.scale); }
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
  bundledCoatsDir = path.join(__dirname, '..', 'sprites');
  settings = loadSettings();

  const coats = coatPaths();
  const preferred = coats.find(p => path.basename(p) === settings.coat);
  if (!coats.length || !(preferred && useCoat(preferred)) && !coats.some(p => useCoat(p))) {
    dialog.showErrorBox('Theo', 'Theo’s pictures are missing (the sprites folder). Please reinstall Theo.');
    app.quit();
    return;
  }
  saveSettings();

  cat = new Cat();
  cat.chaseEnabled = settings.chase;
  cat.setSheet(sheet);
  cat.setScale(SIZES[settings.size] || SIZES.Medium);
  cat.restSide = ['left', 'right', 'off'].includes(settings.restSide) ? settings.restSide : 'right';
  cat.setQuiet(!!settings.quiet);
  toy = new Toy();
  toy.setScale(SIZES[settings.size] || SIZES.Medium);
  cat.toy = toy;
  syncOverlays();
  cat.arrive(screen.getPrimaryDisplay().workArea);
  cat.noteUse(performance.now() / 1000);
  setToy(settings.toy !== false);
  // the first start after installing or updating: show how to use Theo (and what's new), once he has landed
  if (settings.welcomeShown !== app.getVersion()) setTimeout(() => { if (!quitting) openHelp(); }, TEST ? 0 : 1800);

  for (const ev of ['display-added', 'display-removed', 'display-metrics-changed']) screen.on(ev, syncOverlays);

  // Spotify (no login)
  media = createMedia({ dir: path.join(app.getPath('userData'), 'bridge'), log: logError, fake: TEST && process.env.THEO_MEDIA_MOCK === '1' });
  // Older versions kept things Ask Theo no longer uses: 2.0's Anthropic key, and website sign-ins
  // for ChatGPT (2.3), Claude and Gemini (2.4). Delete them, and their old settings.
  const ud = app.getPath('userData');
  try { fs.rmSync(path.join(ud, 'ai-key.bin'), { force: true }); } catch (e) { logError('old key', e); }
  for (const p of ['chatgpt', 'claude', 'gemini']) {
    try { fs.rmSync(path.join(ud, 'Partitions', p), { recursive: true, force: true }); } catch (e) { logError('old sign-in', e); }
  }
  for (const k of ['askIn', 'assistant', 'assistantChosen']) delete settings[k];
  saveSettings();
  keys = new KeyStore(path.join(app.getPath('userData'), 'gemini-key.bin'));
  usage = new Usage(path.join(app.getPath('userData'), 'ask-usage.json')).load();
  // older versions marked any "too many requests" as the day's limit: after an update, start clean
  if (settings.welcomeShown !== app.getVersion() && usage.limitHit) { usage.limitHit = false; usage.save(); }
  reminders = new Reminders(path.join(app.getPath('userData'), 'reminders.json')).load();
  if (process.platform === 'win32' && (app.isPackaged || TEST)) {
    wake = createWake({
      exe: process.env.PORTABLE_EXECUTABLE_FILE || process.execPath, log: (w, m) => logError(w, m),
      saved: Number.isFinite(settings.wakeAt) ? settings.wakeAt : null,
      onSaved: at => { settings.wakeAt = at; saveSettings(); },
      runner: TEST ? ps => { wakeLog.push(ps); return Promise.resolve(true); } : undefined,
    });
    syncWake();
  }
  await keys.load();
  let talkTimer = null;
  talk = new GeminiChat({
    keys, log: logError,
    baseURL: TEST ? process.env.THEO_GEMINI_API : undefined,
    // weather from Open-Meteo; the tests use a stand-in (or none), never the real service
    weather: TEST && !process.env.THEO_WEATHER_API ? false : {
      place: typeof settings.weatherPlace === 'string' ? settings.weatherPlace : null,
      onPlace: name => { settings.weatherPlace = name; saveSettings(); },
      geoBase: TEST ? process.env.THEO_WEATHER_API : undefined,
      forecastBase: TEST ? process.env.THEO_WEATHER_API : undefined,
      archiveBase: TEST ? process.env.THEO_WEATHER_API : undefined,
      country: (() => { try { return app.getLocaleCountryCode() || null; } catch (e) { return null; } })(),   // to pick the right namesake
    },
    emit: (ev, p) => {
      if (ev === 'busy') { cat.setThinking(!!p); toChat('talk:busy', !!p); toChat('talk:update', talk.view()); return; }
      if (!talkTimer) talkTimer = setTimeout(() => { talkTimer = null; toChat('talk:update', talk.view()); }, 40);   // at most ~25 updates/s
    },
  });
  recentPath = path.join(app.getPath('userData'), 'ask-recent.json');
  try { recent = JSON.parse(fs.readFileSync(recentPath, 'utf8')).reduceRight((l, q) => typeof q === 'string' ? remember(l, q) : l, []); } catch (e) { recent = []; }
  setupIpc();

  tray = new Tray(trayIcon());
  tray.setToolTip('Theo the cat');
  refreshMenu();
  tray.on('double-click', () => cat.callHere(screen.getCursorScreenPoint()));
  tray.on('right-click', () => cat.noteUse());

  setInterval(focusTick, 1000);
  setInterval(remindTick, TEST ? 500 : 5000);
  setInterval(() => nudgeTick(15), 15000);
  registerShortcuts();
  setInterval(musicPoll, TEST ? 400 : 3000);
  lastTick = performance.now();
  tick();

  if (TEST) {
    global.__theo = {
      cat, media, opened, clickMenu, handlers,
      menuLabels: () => buildMenu().items.map(i => i.label), // separators appear as ''
      settings: () => settings, hidden: () => hidden,
      chatWin: () => chatWin, musicWin: () => musicWin, helpWin: () => helpWin, focusWin: () => focusWin, settingsWin: () => settingsWin, focus, notices, chimes, focusTick, musicPoll, applySetting, musicSongShown: () => musicShown, reminders: () => reminders, remindTick, wakeLog, callBack, nudgeTick, nudgeUsed: () => nudgeUsed, setTestIdle: s => { testIdle = s; }, talk, keys, usage: () => usage,
      recent: () => recent,
      overlaysVisible: () => [...overlays.values()].some(o => !o.win.isDestroyed() && o.win.isVisible()),
      toy, catMenuOpen: () => !!catMenu, closeCatMenu: () => { if (catMenu) catMenu.closePopup(); },
      overlaysFocusable: () => [...overlays.values()].some(o => !o.win.isDestroyed() && o.win.isFocusable()),
    };
  }
}
