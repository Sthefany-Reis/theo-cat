'use strict';
// Small panels that appear next to the cat. One window per kind of panel, reused.
//  - "active" panels (forms, lists) open from the menu or a shortcut and take keyboard focus.
//  - "passive" panels (reminder alerts, launch summary, today, focus timer) are not focusable at
//    all, so they never steal typing from the app you're working in. Their buttons still work.

const { BrowserWindow, screen } = require('electron');
const path = require('path');

const isMac = process.platform === 'darwin';

const VIEWS = {
  reminder:   { w: 390 },
  reminders:  { w: 410 },
  alert:      { w: 370, passive: true },
  deadlines:  { w: 450 },
  workspaces: { w: 460 },
  launched:   { w: 380, passive: true },
  handover:   { w: 390 },
  note:       { w: 400, keep: true, hideOnBlur: true },
  notes:      { w: 440 },
  music:      { w: 360 }, // stays open while you switch to Spotify; × or Esc closes it
  settings:   { w: 460 },
  focus:      { w: 320, passive: true },
  today:      { w: 370, passive: true },
};

class Panels {
  constructor({ getAnchor, getContext, log }) {
    this.getAnchor = getAnchor;   // () => {spriteTop, centerX, area}
    this.getContext = getContext; // () => data snapshot sent with every init
    this.log = log || (() => {});
    this.list = new Map();        // view -> panel record
  }

  isOpen(view) { const p = this.list.get(view); return !!(p && !p.win.isDestroyed() && p.win.isVisible()); }

  open(view, params = {}) {
    const cfg = VIEWS[view];
    if (!cfg) throw new Error('Unknown panel ' + view);
    let p = this.list.get(view);
    if (!p || p.win.isDestroyed()) p = this.create(view, cfg);
    p.params = params;
    if (p.ready) {
      p.win.webContents.send('panel:params', { params, ctx: this.getContext() });
      if (p.sized) this.reveal(p, true);
    }
    return p.win;
  }

  create(view, cfg) {
    const passive = !!cfg.passive;
    const win = new BrowserWindow({
      width: cfg.w, height: 120, show: false,
      frame: false, transparent: true, backgroundColor: '#00000000', hasShadow: false,
      resizable: false, minimizable: false, maximizable: false, fullscreenable: false,
      skipTaskbar: true, alwaysOnTop: true, focusable: !passive, acceptFirstMouse: true,
      title: 'Tabby',
      webPreferences: { preload: path.join(__dirname, 'panel-preload.js'), contextIsolation: true, sandbox: true },
    });
    win.setAlwaysOnTop(true, isMac ? 'pop-up-menu' : 'screen-saver');
    if (isMac) win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true });
    win.setMenu(null);

    const p = { view, win, cfg, passive, ready: false, sized: false, params: {}, height: 120, bottom: null };
    win.webContents.on('did-finish-load', () => {
      p.ready = true;
      win.webContents.send('panel:init', { view, params: p.params, ctx: this.getContext() });
    });
    win.webContents.on('console-message', e => {
      if (e.level === 'error') this.log('panel:' + view, `${e.message} (${e.sourceId}:${e.lineNumber})`);
    });
    win.webContents.on('before-input-event', (e, input) => {
      if (input.type === 'keyDown' && input.key === 'Escape') { e.preventDefault(); this.close(view); }
    });
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    win.webContents.on('will-navigate', e => e.preventDefault());
    win.on('blur', () => {
      if (cfg.closeOnBlur || cfg.hideOnBlur) this.close(view);
    });
    win.on('closed', () => { if (this.list.get(view) === p) this.list.delete(view); });
    win.loadFile(path.join(__dirname, 'panel', 'panel.html'), { query: { view } });
    this.list.set(view, p);
    return p;
  }

  // The page reports its content height; first report also reveals the panel.
  resize(webContents, height) {
    const p = this.byContents(webContents);
    if (!p) return;
    const area = this.getAnchor().area;
    p.height = Math.max(60, Math.min(Math.round(height), area.height - 20));
    if (!p.sized) { p.sized = true; this.reveal(p, true); return; }
    const b = p.win.getBounds();
    const bottom = b.y + b.height;
    const y = Math.max(area.y + 4, bottom - p.height);
    p.win.setBounds({ x: b.x, y, width: b.width, height: p.height });
  }

  reveal(p, reposition) {
    if (reposition) this.position(p);
    if (p.passive) p.win.showInactive();
    else { p.win.show(); p.win.focus(); }
    p.win.moveTop();
  }

  // Above the cat, centred on it, kept on screen, stacked above other open panels.
  position(p) {
    const { spriteTop, centerX, area } = this.getAnchor();
    const w = p.cfg.w, h = p.height;
    let x = Math.round(centerX - w / 2);
    x = Math.max(area.x + 4, Math.min(area.x + area.width - w - 4, x));
    let y = Math.round(spriteTop - h - 4);
    const others = [...this.list.values()]
      .filter(o => o !== p && !o.win.isDestroyed() && o.win.isVisible())
      .map(o => o.win.getBounds())
      .sort((a, b) => b.y - a.y);
    for (const o of others) {
      const overlapX = x < o.x + o.width && x + w > o.x;
      const overlapY = y < o.y + o.height && y + h > o.y;
      if (overlapX && overlapY) y = o.y - h - 6;
    }
    if (y < area.y + 4) {
      // no room above: put it beside the stack instead
      y = Math.max(area.y + 4, Math.round(spriteTop - h - 4));
      x = centerX > area.x + area.width / 2 ? Math.max(area.x + 4, x - w - 12) : Math.min(area.x + area.width - w - 4, x + w + 12);
    }
    p.win.setBounds({ x, y, width: w, height: h });
  }

  close(view) {
    const p = this.list.get(view);
    if (!p || p.win.isDestroyed()) return;
    if (p.cfg.keep) p.win.hide(); // the note box stays loaded so it opens instantly
    else p.win.destroy();
  }

  closeBy(webContents) { const p = this.byContents(webContents); if (p) this.close(p.view); }

  byContents(wc) { for (const p of this.list.values()) if (!p.win.isDestroyed() && p.win.webContents === wc) return p; return null; }

  broadcast(channel, data) {
    for (const p of this.list.values()) if (p.ready && !p.win.isDestroyed()) p.win.webContents.send(channel, data);
  }

  windowOf(webContents) { const p = this.byContents(webContents); return p ? p.win : null; }
}

module.exports = { Panels, VIEWS };
